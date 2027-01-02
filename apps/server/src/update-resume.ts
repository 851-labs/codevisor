import { randomUUID } from "node:crypto"

import type { EventEnvelope } from "@codevisor/api"
import { sandboxPauseNotice } from "@codevisor/chat-core/sandbox-pause-words"

import type { PausedTurn, PausedTurnStore } from "./paused-turns.js"
import { queueRestartResumeOnce, updateResumeNotice } from "./restart-notice.js"
import { pendingAgentQuestion } from "./routes/parked-questions.js"
import { drainPromptQueue, hasLiveTurn } from "./routes/prompt-queue.js"
import { ensureAgentSessionFor } from "./routes/session-workspace.js"
import { recordUserPrompt } from "./routes/user-prompts.js"
import {
  failureMessage,
  run,
  sessionIsArchived,
  swallowError,
  type CodevisorServerServices,
  type EventFanout,
  type RouteState
} from "./server-context.js"
import { isRecord } from "./unknown-values.js"
import { forgetUpdatePause } from "./update-pauses.js"

export const WOKEN_TOGETHER = 3
export const LONGEST_WAKE_MS = 3_000
export const NATIVE_RESUME_START_MS = 20_000

export interface UpdateResumer {
  readonly resume: (turns: ReadonlyArray<PausedTurn>) => void
  readonly isPending: (sessionId: string) => boolean
  readonly cancel: (sessionId: string) => void
  readonly close: () => void
}

interface TurnStart {
  readonly within: (ms: number) => Promise<boolean>
  readonly stop: () => void
}

export interface UpdateResumerDeps {
  readonly pausedTurns: PausedTurnStore
  readonly continueSession: (turn: PausedTurn) => Promise<Continued>
  readonly watchTurnStart: (sessionId: string) => TurnStart
  readonly log?: ((line: string) => void) | undefined
}

export type Continued = "woken" | "left"

export const makeUpdateResumer = (deps: UpdateResumerDeps): UpdateResumer => {
  const { pausedTurns, continueSession } = deps
  const log = deps.log ?? ((line: string) => console.log(line))
  const places = new Map<string, NodeJS.Timeout>()
  let waiting: ReadonlyArray<PausedTurn> = []

  const isWaiting = (sessionId: string): boolean =>
    waiting.some((turn) => turn.sessionId === sessionId)

  const leavePlace = (sessionId: string): void => {
    if (!places.has(sessionId)) return
    clearTimeout(places.get(sessionId))
    places.delete(sessionId)
    wakeNext()
  }

  const fire = async (turn: PausedTurn): Promise<Continued> => {
    try {
      return await continueSession(turn)
    } catch (cause) {
      log(`Could not continue ${turn.sessionId} after the update: ${failureMessage(cause)}`)
      return "left"
    } finally {
      pausedTurns.remove(turn.sessionId)
    }
  }

  const wake = async (turn: PausedTurn): Promise<void> => {
    const { sessionId } = turn
    places.set(
      sessionId,
      setTimeout(() => leavePlace(sessionId), LONGEST_WAKE_MS)
    )
    const started = deps.watchTurnStart(sessionId)
    try {
      if ((await fire(turn)) === "woken") await started.within(LONGEST_WAKE_MS)
    } finally {
      started.stop()
      leavePlace(sessionId)
    }
  }

  const wakeNext = (): void => {
    while (places.size < WOKEN_TOGETHER) {
      const [next, ...rest] = waiting
      if (next === undefined) return
      waiting = rest
      void wake(next)
    }
  }

  return {
    resume: (turns) => {
      const added = turns.filter(({ sessionId }) => !isWaiting(sessionId) && !places.has(sessionId))
      if (added.length > 0) log(`Continuing ${added.length} chat(s) paused for the update`)
      waiting = [...waiting, ...added]
      wakeNext()
    },
    isPending: isWaiting,
    cancel: (sessionId) => {
      waiting = waiting.filter((turn) => turn.sessionId !== sessionId)
      pausedTurns.remove(sessionId)
    },
    close: () => {
      waiting = []
      for (const timer of places.values()) clearTimeout(timer)
      places.clear()
    }
  }
}

export const continueAfterUpdate = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  turn: PausedTurn
): Promise<Continued> => {
  const { sessionId } = turn
  forgetUpdatePause(services, sessionId)
  if (!(await canContinue(services, sessionId))) return "left"
  if (await waitsForAnswer(services, turn)) return "left"
  const notice = noticeFor(routeState, turn)
  routeState.sandboxPauses.tell(sessionId)
  if (await resumedNatively(services, fanout, serverId, turn, notice)) {
    void drainPromptQueue(services, fanout, routeState, serverId, sessionId).catch(swallowError)
    return "woken"
  }

  await queueRestartResumeOnce(services, sessionId, notice)
  void drainPromptQueue(services, fanout, routeState, serverId, sessionId).catch(swallowError)
  return "woken"
}

const noticeFor = (
  { sandboxPauses }: RouteState,
  { pausedAt, stoppedTasks = [], move }: PausedTurn
): string => {
  const pause = sandboxPauses.during(pausedAt)
  if (pause === undefined) return updateResumeNotice(stoppedTasks, move)
  return sandboxPauseNotice(pause, stoppedTasks)
}

const canContinue = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<boolean> => {
  if (hasLiveTurn(services, sessionId)) return false
  const session = await run(services.db.getSessionSummary(sessionId))
  return !(await sessionIsArchived(services, session))
}

const waitsForAnswer = async (
  services: CodevisorServerServices,
  { sessionId, stoppedTasks = [] }: PausedTurn
): Promise<boolean> =>
  stoppedTasks.length === 0 && (await pendingAgentQuestion(services, sessionId)) !== undefined

const resumedNatively = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  { sessionId, stoppedTasks = [], resumesInterruptedTurn }: PausedTurn,
  notice: string
): Promise<boolean> => {
  if (resumesInterruptedTurn !== true || (await agentSessionLoaded(services, sessionId))) {
    return false
  }

  const started = watchTurnStart(fanout, sessionId)
  try {
    await ensureAgentSessionFor(services, fanout, serverId, sessionId, {
      resumeInterruptedTurn: { notice, stoppedTasks }
    }).catch(swallowError)
    const isOpen = await agentSessionLoaded(services, sessionId)
    if (!isOpen || !(await started.within(NATIVE_RESUME_START_MS))) {
      await closeAgentSession(services, sessionId)
      return false
    }
  } finally {
    started.stop()
  }

  await recordUserPrompt(services, fanout, serverId, sessionId, {
    messageId: randomUUID(),
    text: notice,
    attachments: undefined,
    origin: "system",
    startsTurn: false
  }).catch(swallowError)
  return true
}

const closeAgentSession = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<void> => {
  const agentSessionId = await agentSessionIdOf(services, sessionId)
  await run(services.agents.closeAgentSession(agentSessionId)).catch(swallowError)
}

const agentSessionLoaded = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<boolean> =>
  services.agents.loadedAgentSessionIds().includes(await agentSessionIdOf(services, sessionId))

const agentSessionIdOf = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<string> =>
  (await run(services.db.getSessionSummary(sessionId))).agentSessionId ?? sessionId

export const watchTurnStart = (fanout: EventFanout, sessionId: string): TurnStart => {
  let started = false
  let wake: (() => void) | undefined
  const stop = fanout.subscribe((event) => {
    if (!isTurnStart(event, sessionId)) return
    started = true
    wake?.()
  })
  const within = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (started) return resolve(true)
      const timer = setTimeout(() => resolve(false), ms)
      wake = () => {
        clearTimeout(timer)
        resolve(true)
      }
    })
  return { stop, within }
}

const isTurnStart = (event: EventEnvelope, sessionId: string): boolean =>
  event.kind === "session.updated" &&
  event.subjectId === sessionId &&
  isRecord(event.payload) &&
  event.payload.turnState === "started"
