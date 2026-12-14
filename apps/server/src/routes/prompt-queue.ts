import { AgentRuntimeError, harnessFailureKind, plainFailureText } from "@codevisor/agent-runtime"
import { type ConnectedClient, type EventEnvelope, type PromptQueueItem } from "@codevisor/api"
import { queuedPrompt } from "@codevisor/chat-core"
import { Effect } from "effect"

import {
  appendAndPublish,
  failureMessage,
  forgetTurnIfArchived,
  run,
  sessionIsArchived,
  swallowError,
  type CodevisorServerServices,
  type EventFanout,
  type RouteState
} from "../server-context.js"
import { isRecord } from "../unknown-values.js"
import { attachHandoff, heldForHandoff } from "./bot-handoff-queue.js"
import { botForChat } from "./bot-turns.js"
import { coalesceWakeUps, heldForUsageLimit } from "./bot-usage-hold.js"
import { heldByParkedQuestion } from "./parked-questions.js"
import { logPromptFailure } from "./prompt-failures.js"
import { promptInput } from "./prompt-input.js"
import { publishPromptQueue } from "./prompt-queue-publish.js"
import { ClaimedPromptFailure, drainWithRetries, retryUntilDone } from "./prompt-queue-retry.js"
import { steerClaimedPrompt } from "./prompt-steering.js"
import { beginPromptTurn, recordTurnStart, releasePromptTurn } from "./prompt-turn.js"
import { ensureAgentSessionFor } from "./session-workspace.js"
import { reportTurnFailure } from "./turn-failure-reports.js"
import { pausedForUpdate, sessionHarnessId } from "./update-pause-gate.js"
import { recordUserPrompt } from "./user-prompts.js"

export const hasLiveTurn = (services: CodevisorServerServices, sessionId: string): boolean =>
  Effect.runSync(services.db.hasLiveTurn(sessionId))

const staleStreamingTurnQuietMs = 2 * 60 * 1000

export const reconcileStaleStreamingTurns = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  _routeState: RouteState,
  _serverId: string
): Promise<number> => {
  const cutoff = new Date(Date.now() - staleStreamingTurnQuietMs).toISOString()
  const staleSessions = await run(services.db.listQuietStreamingSessions(cutoff))
  let repaired = 0
  for (const sessionId of staleSessions) {
    repaired += await run(
      Effect.suspend(() => {
        if (hasLiveTurn(services, sessionId)) return Effect.succeed(0)
        return Effect.flatMap(
          services.db.reconcileQuietStreamingSession(sessionId, cutoff),
          (result) =>
            Effect.as(
              Effect.forEach(result.events, (event) => fanout.publish(event)),
              result.repaired
            )
        )
      })
    )
  }
  return repaired
}

export { publishPromptQueue }

export const makeTurnDispatchListener =
  (
    services: CodevisorServerServices,
    fanout: EventFanout,
    routeState: RouteState,
    serverId: string
  ) =>
  (event: EventEnvelope): void => {
    if (event.kind !== "session.updated" && event.kind !== "session.error") return
    const payload = isRecord(event.payload) ? event.payload : {}
    if (event.kind === "session.updated" && payload.turnState === "started") {
      void forgetTurnIfArchived(services, routeState, event.subjectId).catch(swallowError)
      return
    }
    const terminal =
      event.kind === "session.error" ||
      payload.turnState === "ended" ||
      typeof payload.stopReason === "string"
    if (!terminal) return
    const queueItemId = typeof payload.queueItemId === "string" ? payload.queueItemId : undefined
    const completed =
      queueItemId !== undefined &&
      Effect.runSync(services.db.completeEndedPrompt(event.subjectId, queueItemId))
    if (hasLiveTurn(services, event.subjectId)) return
    if (completed) releasePromptTurn(routeState, event.subjectId, [queueItemId])
    trackPromptRun(
      event.subjectId,
      drainPromptQueue(services, fanout, routeState, serverId, event.subjectId)
    )
  }

const sessionUpdateGate = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<{ readonly harnessId: string; readonly harnessName: string } | undefined> => {
  const lifecycle = services.lifecycle
  if (lifecycle === undefined) return undefined
  const session = await run(services.db.getSessionSummary(sessionId)).catch(swallowError)
  if (session === undefined || !lifecycle.isGated(session.harnessId)) return undefined
  const catalogName = services.agents.catalog.find(
    (definition) => definition.id === session.harnessId
  )?.name
  /* v8 ignore next */
  return { harnessId: session.harnessId, harnessName: catalogName ?? session.harnessId }
}

const holdForRestartDrain = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  sessionId: string
): Promise<void> => {
  const firstHold = !routeState.restartHeldSessions.has(sessionId)
  const gate = routeState.restart.gateFor(await sessionHarnessId(services, sessionId))
  routeState.restartHeldSessions.set(sessionId, gate)
  await publishPromptQueue(services.db, fanout, sessionId)
  if (firstHold) {
    await appendAndPublish(services.db, fanout, "session.updateGate.updated", sessionId, {
      ...gate,
      state: "waiting"
    }).catch(swallowError)
  }
}

export const drainPromptQueue = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> =>
  drainWithRetries(services, fanout, serverId, sessionId, () =>
    drainPromptQueueOnce(services, fanout, routeState, serverId, sessionId)
  )

const drainPromptQueueOnce = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> => {
  if (await pausedForUpdate(services, routeState, sessionId)) {
    await holdForRestartDrain(services, fanout, routeState, sessionId)
    return
  }
  if (routeState.updateResume.isPending(sessionId)) {
    await publishPromptQueue(services.db, fanout, sessionId)
    return
  }
  if (hasLiveTurn(services, sessionId)) {
    await steerQueuedPrompts(services, fanout, routeState, serverId, sessionId)
    await publishPromptQueue(services.db, fanout, sessionId)
    return
  }
  await onDispatchChain(sessionId, () =>
    dispatchNextPrompt(services, fanout, routeState, serverId, sessionId)
  )
}

const dispatchChains = new Map<string, Promise<unknown>>()

const onDispatchChain = <A>(sessionId: string, task: () => Promise<A>): Promise<A> => {
  const next = (dispatchChains.get(sessionId) ?? Promise.resolve()).then(task)
  const settled = next.catch(swallowError)
  dispatchChains.set(sessionId, settled)
  void settled.finally(() => {
    if (dispatchChains.get(sessionId) === settled) dispatchChains.delete(sessionId)
  })
  return next
}

const dispatchNextPrompt = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> => {
  if (hasLiveTurn(services, sessionId)) {
    await publishPromptQueue(services.db, fanout, sessionId)
    return
  }
  const turn = await beginPromptTurn(services, routeState, sessionId)
  let dispatched = false
  try {
    const gate = await sessionUpdateGate(services, sessionId)
    if (gate !== undefined) {
      const firstHold = !routeState.gatedSessions.has(sessionId)
      routeState.gatedSessions.set(sessionId, gate.harnessId)
      await publishPromptQueue(services.db, fanout, sessionId)
      if (firstHold) {
        await appendAndPublish(services.db, fanout, "session.updateGate.updated", sessionId, {
          harnessId: gate.harnessId,
          harnessName: gate.harnessName,
          state: "waiting"
        }).catch(swallowError)
      }
      return
    }
    if (turn.isReleased()) return
    if (await sessionIsArchived(services, await run(services.db.getSessionSummary(sessionId))))
      return
    /* v8 ignore start */
    if (
      services.lifecycle !== undefined &&
      turn.harnessId !== undefined &&
      services.lifecycle.isGated(turn.harnessId)
    ) {
      const firstHold = !routeState.gatedSessions.has(sessionId)
      routeState.gatedSessions.set(sessionId, turn.harnessId)
      if (firstHold) {
        const harnessName =
          services.agents.catalog.find((definition) => definition.id === turn.harnessId)?.name ??
          turn.harnessId
        await appendAndPublish(services.db, fanout, "session.updateGate.updated", sessionId, {
          harnessId: turn.harnessId,
          harnessName,
          state: "waiting"
        }).catch(() => undefined)
      }
      return
    }
    /* v8 ignore stop */
    if (routeState.restart.gates(turn.harnessId)) {
      await holdForRestartDrain(services, fanout, routeState, sessionId)
      return
    }
    if (
      (await heldForUsageLimit(services, sessionId)) ||
      (await heldForHandoff(services, sessionId)) ||
      (await heldByParkedQuestion(services, fanout, serverId, sessionId))
    ) {
      await publishPromptQueue(services.db, fanout, sessionId)
      return
    }
    const item = await onSteerChain(sessionId, async () => {
      await attachHandoff(services, sessionId)
      await coalesceWakeUps(services, sessionId)
      return run(services.db.claimPromptQueueItem(sessionId))
    })
    await publishPromptQueue(services.db, fanout, sessionId).catch((cause: unknown) => {
      throw item === undefined ? cause : new ClaimedPromptFailure(item, cause)
    })
    if (item === undefined) return
    dispatched = true
    turn.runs(item.id)
    trackPromptRun(
      sessionId,
      runPromptInBackground(
        services,
        fanout,
        routeState,
        serverId,
        sessionId,
        item,
        queuedClient(routeState, item)
      )
    )
  } finally {
    if (!dispatched) turn.release()
  }
}

const promptRuns = new Map<string, Set<Promise<void>>>()

const trackPromptRun = (sessionId: string, prompting: Promise<void>): void => {
  const settled = prompting.catch(swallowError)
  const runs = promptRuns.get(sessionId) ?? new Set<Promise<void>>()
  promptRuns.set(sessionId, runs)
  runs.add(settled)
  void settled.finally(() => {
    runs.delete(settled)
    if (runs.size === 0 && promptRuns.get(sessionId) === runs) promptRuns.delete(sessionId)
  })
}

export const promptRunsSettled = async (sessionId: string): Promise<void> => {
  for (let runs = promptRuns.get(sessionId); runs !== undefined; runs = promptRuns.get(sessionId)) {
    await Promise.allSettled(runs)
  }
}

const steerChains = new Map<string, Promise<unknown>>()

const onSteerChain = <A>(sessionId: string, task: () => Promise<A>): Promise<A> => {
  const next = (steerChains.get(sessionId) ?? Promise.resolve()).then(task)
  const settled = next.catch(swallowError)
  steerChains.set(sessionId, settled)
  void settled.finally(() => {
    if (steerChains.get(sessionId) === settled) steerChains.delete(sessionId)
  })
  return next
}

const steerQueuedPrompts = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> =>
  onSteerChain(sessionId, () =>
    steerPendingPrompts(services, fanout, routeState, serverId, sessionId)
  ).catch(swallowError)

export const steerQueuedPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  queueItemId: string
): Promise<boolean> =>
  onSteerChain(sessionId, async () => {
    const item = await run(services.db.claimPromptQueueItem(sessionId, queueItemId))
    /* v8 ignore next */
    if (item === undefined) return false
    return steerClaimedPrompt(services, fanout, serverId, sessionId, item)
  })

export const steerQueuedPromptsThrough = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  queueItemId: string
): Promise<boolean> =>
  onSteerChain(sessionId, async () => {
    const queue = await run(services.db.listPromptQueue(sessionId))
    const through = queue.findIndex((item) => item.id === queueItemId)
    for (const queued of queue.slice(0, through + 1)) {
      const item = await run(services.db.claimPromptQueueItem(sessionId, queued.id))
      /* v8 ignore next */
      if (item === undefined) return false
      if (!(await steerClaimedPrompt(services, fanout, serverId, sessionId, item))) return false
    }
    return through !== -1
  })

const steerPendingPrompts = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> => {
  if ((await botForChat(services, sessionId)) === undefined) return
  while (true) {
    const item = await run(services.db.claimPromptQueueItem(sessionId))
    if (item === undefined) return
    if (await steerClaimedPrompt(services, fanout, serverId, sessionId, item)) continue

    if (!hasLiveTurn(services, sessionId)) {
      trackPromptRun(sessionId, drainPromptQueue(services, fanout, routeState, serverId, sessionId))
    }
    return
  }
}

interface PromptClient {
  readonly clientId: string
  readonly platform: ConnectedClient["platform"] | undefined
}

const clientPlatform = (
  routeState: RouteState,
  clientId: string
): ConnectedClient["platform"] | undefined =>
  routeState.clientControl
    .list()
    .find((client) => client.clientId.toLowerCase() === clientId.toLowerCase())?.platform

const queuedClient = (routeState: RouteState, item: PromptQueueItem): PromptClient | undefined =>
  item.clientId === undefined
    ? undefined
    : { clientId: item.clientId, platform: clientPlatform(routeState, item.clientId) }

const runPromptInBackground = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem,
  client: PromptClient | undefined
): Promise<void> => {
  let succeeded = false
  try {
    await recordUserPrompt(services, fanout, serverId, sessionId, {
      ...queuedPrompt(item),
      startsTurn: true
    })
    if (client === undefined) {
      await services.mcp?.beginTurn(sessionId)
    } else {
      await services.mcp?.beginTurn(sessionId, {
        clientId: client.clientId,
        ...(client.platform === undefined ? {} : { clientPlatform: client.platform })
      })
    }
    await recordTurnStart(services, sessionId).catch(swallowError)
    const agentSession = await ensureAgentSessionFor(services, fanout, serverId, sessionId)
    const prompt = await promptInput(
      services,
      sessionId,
      {
        text: item.text,
        ...(item.attachments === undefined ? {} : { attachments: item.attachments }),
        ...(item.origin === undefined ? {} : { origin: item.origin })
      },
      agentSession.skills
    )
    await run(services.db.recordPromptAppContexts(sessionId, item.id, prompt.delivered))
    await run(services.agents.prompt(agentSession.sessionId, prompt.input))
    succeeded = true
  } catch (cause) {
    logPromptFailure(sessionId, cause)
    await reportPromptFailure(services, fanout, serverId, sessionId, item, cause)
  } finally {
    await finishPrompt(services, fanout, routeState, serverId, sessionId, item, succeeded)
  }
}

const reportPromptFailure = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem,
  cause: unknown
): Promise<void> => {
  const signedOut = isAuthenticationFailure(cause)
  if (signedOut) {
    await retryUntilDone(sessionId, async () => {
      const session = await run(services.db.getSessionSummary(sessionId))
      /* v8 ignore next */
      if (session.harnessAccountId !== undefined) {
        await services.auth?.markAccountExpired(session.harnessAccountId, failureMessage(cause))
      }
    })
    await retryUntilDone(sessionId, () =>
      appendAndPublish(services.db, fanout, "session.authRequired", sessionId, {
        detail: failureMessage(cause),
        serverId
      })
    )
  }
  const message = plainFailureText(failureMessage(cause))
  const stopKind = signedOut ? "authRequired" : harnessFailureKind({ message })
  await retryUntilDone(sessionId, () =>
    appendAndPublish(services.db, fanout, "session.error", sessionId, {
      message,
      stopKind,
      queueItemId: item.id,
      serverId
    })
  )
  await retryUntilDone(sessionId, () =>
    reportTurnFailure(services.db, sessionId, { cause, stopKind })
  )
}

const finishPrompt = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem,
  delivered: boolean
): Promise<void> => {
  const finished = await retryUntilDone(sessionId, () =>
    run(services.db.finishPromptQueueItem(sessionId, item.id, { delivered }))
  )
  if (finished !== true || hasLiveTurn(services, sessionId)) return
  releasePromptTurn(routeState, sessionId, [item.id])
  trackPromptRun(sessionId, drainPromptQueue(services, fanout, routeState, serverId, sessionId))
}

const isAuthenticationFailure = (cause: unknown): boolean => {
  if (cause instanceof AgentRuntimeError && cause.authRequired === true) return true
  const message = failureMessage(cause).toLowerCase()
  return (
    message.includes("authentication") ||
    message.includes("unauthorized") ||
    message.includes("not logged in") ||
    message.includes("sign-in") ||
    message.includes("sign in") ||
    message.includes("token expired")
  )
}
