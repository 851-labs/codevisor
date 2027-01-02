import {
  AgentRuntimeError,
  harnessFailureKind,
  normalizePromptInput,
  plainFailureText,
  type PromptInput
} from "@codevisor/agent-runtime"
import { type ConnectedClient, type EventEnvelope, type PromptQueueItem } from "@codevisor/api"
import { queuedPrompt } from "@codevisor/chat-core"
import { sandboxPauseNote } from "@codevisor/chat-core/sandbox-pause-words"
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
import { heldForUsageLimit } from "./bot-usage-hold.js"
import { leadingEvents, mergeIntoFirst } from "./event-merging.js"
import { heldByParkedQuestion } from "./parked-questions.js"
import { logPromptFailure } from "./prompt-failures.js"
import { promptInput } from "./prompt-input.js"
import { publishPromptQueue } from "./prompt-queue-publish.js"
import { ClaimedPromptFailure, drainWithRetries, retryUntilDone } from "./prompt-queue-retry.js"
import { onSteerChain, steerWaitingPrompts } from "./prompt-queue-steering.js"
import { trackPromptRun } from "./prompt-runs.js"
import { beginPromptTurn, recordTurnStart, releasePromptTurn } from "./prompt-turn.js"
import { isQueuedEvent } from "./queued-events.js"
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
export { promptRunsSettled } from "./prompt-runs.js"

export const makeTurnDispatchListener =
  (
    services: CodevisorServerServices,
    fanout: EventFanout,
    routeState: RouteState,
    serverId: string
  ) =>
  (event: EventEnvelope): void => {
    const payload = isRecord(event.payload) ? event.payload : {}
    if (letsEventsIn(event.kind, payload)) {
      void drainQueuedEvents(services, fanout, routeState, serverId, event.subjectId).catch(
        swallowError
      )
    }
    if (event.kind !== "session.updated" && event.kind !== "session.error") return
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
    void drainPromptQueue(services, fanout, routeState, serverId, event.subjectId)
  }

const letsEventsIn = (
  kind: EventEnvelope["kind"],
  payload: Readonly<Record<string, unknown>>
): boolean => {
  if (kind === "session.updated") return payload.turnState === "started"
  return kind === "session.output" && payload.sessionUpdate === "question_resolved"
}

const drainQueuedEvents = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  sessionId: string
): Promise<void> => {
  if (!hasLiveTurn(services, sessionId)) return

  const queue = await run(services.db.listPromptQueue(sessionId))
  if (!queue.some(isQueuedEvent)) return

  await drainPromptQueue(services, fanout, routeState, serverId, sessionId)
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
  trackPromptRun(
    services.db,
    drainWithRetries(services, fanout, serverId, sessionId, () =>
      drainPromptQueueOnce(services, fanout, routeState, serverId, sessionId)
    )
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
    await steerWaitingPrompts(services, fanout, serverId, sessionId)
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
      (await heldByParkedQuestion(services, sessionId))
    ) {
      await publishPromptQueue(services.db, fanout, sessionId)
      return
    }
    const item = await onSteerChain(sessionId, async () => {
      await attachHandoff(services, sessionId)
      const queue = await run(services.db.listPromptQueue(sessionId))
      await mergeIntoFirst(services, sessionId, leadingEvents(queue))
      return run(services.db.claimPromptQueueItem(sessionId))
    })
    await publishPromptQueue(services.db, fanout, sessionId).catch((cause: unknown) => {
      throw item === undefined ? cause : new ClaimedPromptFailure(item, cause)
    })
    if (item === undefined) return
    dispatched = true
    turn.runs(item.id)
    void trackPromptRun(
      services.db,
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
    const input = await withPauseNote(services, routeState, sessionId, item, prompt.input)
    await run(services.agents.prompt(agentSession.sessionId, input))
    succeeded = true
  } catch (cause) {
    logPromptFailure(sessionId, cause)
    await reportPromptFailure(services, fanout, serverId, sessionId, item, cause)
  } finally {
    await finishPrompt(services, fanout, routeState, serverId, sessionId, item, succeeded)
  }
}

const withPauseNote = async (
  services: CodevisorServerServices,
  { sandboxPauses }: RouteState,
  sessionId: string,
  item: PromptQueueItem,
  input: string | PromptInput
): Promise<string | PromptInput> => {
  if (item.text.startsWith("/")) return input
  const pause = sandboxPauses.untold(await run(services.db.getSessionSummary(sessionId)))
  if (pause === undefined) return input
  sandboxPauses.tell(sessionId)
  const { text, ...rest } = normalizePromptInput(input)
  return { ...rest, text: `${sandboxPauseNote(pause)}\n\n${text}` }
}

const missingHarnessWords = async (
  services: CodevisorServerServices,
  sessionId: string,
  cause: unknown
): Promise<string | undefined> => {
  if (!/ not found on PATH\b/.test(failureMessage(cause))) return undefined
  const session = await run(services.db.getSessionSummary(sessionId)).catch(swallowError)
  const harness = services.agents.catalog.find(({ id }) => id === session?.harnessId)
  return `${harness?.name ?? "The agent"} isn't installed on this machine. Install it in Settings, then send your message again.`
}

const promptStopKind = (failure: {
  readonly signedOut: boolean
  readonly missing: boolean
  readonly message: string
}) => {
  if (failure.signedOut) return "authRequired"
  return failure.missing ? "notInstalled" : harnessFailureKind({ message: failure.message })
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
  const missing = await missingHarnessWords(services, sessionId, cause)
  const message = missing ?? plainFailureText(failureMessage(cause))
  const stopKind = promptStopKind({ signedOut, missing: missing !== undefined, message })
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
  void drainPromptQueue(services, fanout, routeState, serverId, sessionId)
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
