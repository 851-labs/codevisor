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

export const UPDATE_RESUME_STAGGER_MS = 3_000
export const NATIVE_RESUME_START_MS = 20_000

export interface UpdateResumer {
  readonly resume: (turns: ReadonlyArray<PausedTurn>) => void
  readonly isPending: (sessionId: string) => boolean
  readonly cancel: (sessionId: string) => void
  readonly close: () => void
}

export interface UpdateResumerDeps {
  readonly pausedTurns: PausedTurnStore
  readonly continueSession: (turn: PausedTurn) => Promise<void>
  readonly staggerMs?: number | undefined
  readonly log?: ((line: string) => void) | undefined
}

export const makeUpdateResumer = (deps: UpdateResumerDeps): UpdateResumer => {
  const { pausedTurns, continueSession } = deps
  const staggerMs = deps.staggerMs ?? UPDATE_RESUME_STAGGER_MS
  const log = deps.log ?? ((line: string) => console.log(line))
  const timers = new Map<string, NodeJS.Timeout>()

  const fire = async (turn: PausedTurn): Promise<void> => {
    timers.delete(turn.sessionId)
    try {
      await continueSession(turn)
    } catch (cause) {
      log(`Could not continue ${turn.sessionId} after the update: ${failureMessage(cause)}`)
    }
    pausedTurns.remove(turn.sessionId)
  }

  const schedule = (turn: PausedTurn, slot: number): void => {
    const timer = setTimeout(() => void fire(turn), slot * staggerMs)
    timer.unref()
    timers.set(turn.sessionId, timer)
  }

  return {
    resume: (turns) => {
      const waiting = turns.filter((turn) => !timers.has(turn.sessionId))
      if (waiting.length > 0) log(`Continuing ${waiting.length} chat(s) paused for the update`)
      waiting.forEach(schedule)
    },
    isPending: (sessionId) => timers.has(sessionId),
    cancel: (sessionId) => {
      clearTimeout(timers.get(sessionId))
      timers.delete(sessionId)
      pausedTurns.remove(sessionId)
    },
    close: () => {
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }
}

export const continueAfterUpdate = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string,
  turn: PausedTurn
): Promise<void> => {
  const { sessionId } = turn
  forgetUpdatePause(services, sessionId)
  if (!(await canContinue(services, sessionId))) return
  if (await waitsForAnswer(services, turn)) return
  const notice = noticeFor(routeState, turn)
  routeState.sandboxPauses.tell(sessionId)
  if (await resumedNatively(services, fanout, serverId, turn, notice)) {
    void drainPromptQueue(services, fanout, routeState, serverId, sessionId).catch(swallowError)
    return
  }

  await queueRestartResumeOnce(services, sessionId, notice)
  void drainPromptQueue(services, fanout, routeState, serverId, sessionId).catch(swallowError)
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

const watchTurnStart = (fanout: EventFanout, sessionId: string) => {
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
