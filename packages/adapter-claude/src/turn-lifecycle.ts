import { randomUUID } from "node:crypto"

import { normalizePromptInput, type RuntimeEvent } from "@codevisor/agent-runtime"
import type { TurnStopKind } from "@codevisor/api"

import { claudeContent } from "./attachments.js"
import { deferred } from "./internal.js"
import { managedProcesses } from "./query-process.js"
import { claudeSessionTitle } from "./session-titles.js"
import type { ClaudeSession, DeferredClaudePrompt } from "./session.js"
import { retiredError, startupError } from "./startup-failure.js"
import { recordTaskWakes } from "./task-wakes.js"

export interface TurnEnding {
  readonly stopDetail?: string | undefined
  readonly retryable?: boolean | undefined
  readonly stopKind?: TurnStopKind | undefined
  readonly resetsAt?: string | undefined
}

export const refreshClaudeSessionTitle = async (session: ClaudeSession): Promise<void> => {
  try {
    const info = await session.getSessionInfo(session.sdkSessionId, { dir: session.cwd })
    const title = claudeSessionTitle(info)
    if (title === undefined || title === session.lastHarnessTitle) return
    session.lastHarnessTitle = title
    await session.emit({
      kind: "session.updated",
      payload: { sessionUpdate: "session_info_update", title },
      subjectId: session.key
    })
  } catch {}
}

export const finishActiveTurn = (
  session: ClaudeSession,
  stopReason: string,
  ending: TurnEnding = {}
): Promise<void> => {
  const completion = session.turnCompletion
  if (!session.turnActive) return completion?.promise ?? Promise.resolve()

  session.turnActive = false
  session.deferredTaskResult = undefined
  session.awaitingRecoveryResult = false
  session.rootReplyComplete = false
  const wasInterrupted = session.interruptRequested
  const pending = session.pendingPrompt
  session.pendingPrompt = undefined
  const toolEvents: Array<RuntimeEvent> = []
  for (const toolUseId of Array.from(session.openToolCalls)) {
    session.openToolCalls.delete(toolUseId)
    const title = session.finishedToolTitles.get(toolUseId)
    toolEvents.push({
      kind: "session.output",
      payload: {
        sessionUpdate: "tool_call_update",
        status: wasInterrupted ? "cancelled" : "failed",
        toolCallId: toolUseId,
        ...(title === undefined ? {} : { title })
      },
      subjectId: session.key
    })
  }
  session.accumulators.clear()
  session.finishedToolTitles.clear()
  session.taskToolUses.clear()
  session.skillCalls.clear()
  session.subagentMessageIds.clear()
  session.subagentLastTexts.clear()
  session.forkedCommands.clear()
  session.forkedCommandReplyPending = false

  const ended: RuntimeEvent = {
    kind: "session.updated",
    payload: {
      initiatedBy: session.initiatedBy,
      stopReason,
      ...(ending.stopDetail === undefined ? {} : { stopDetail: ending.stopDetail }),
      ...(ending.stopKind === undefined ? {} : { stopKind: ending.stopKind }),
      ...(ending.resetsAt === undefined ? {} : { resetsAt: ending.resetsAt }),
      ...(ending.retryable === true ? { retryable: true } : {}),
      turnId: session.turnId,
      turnState: "ended"
    },
    subjectId: session.key
  }
  const finalize = async (): Promise<void> => {
    try {
      for (const event of toolEvents) await session.emit(event)
      await session.emit(ended)
      pending?.resolve({ stopReason })
      completion?.resolve()
    } catch (cause) {
      pending?.reject(cause)
      completion?.reject(cause)
      throw cause
    } finally {
      session.interruptRequested = false
    }
    await dispatchNextDeferredPrompt(session)
  }
  void finalize()
  return completion?.promise ?? Promise.resolve()
}

const dispatchPrompt = async (
  session: ClaudeSession,
  input: DeferredClaudePrompt["input"]
): Promise<void> => {
  await ensureTurnStarted(session, "user")
  session.input.push({
    message: { content: claudeContent(normalizePromptInput(input)), role: "user" },
    parent_tool_use_id: null,
    session_id: session.sdkSessionId,
    type: "user",
    ...(managedProcesses.has(session.q) && { uuid: session.turnId })
  })
}

const dispatchNextDeferredPrompt = async (session: ClaudeSession): Promise<void> => {
  if (session.deferredPrompts.length === 0) return
  if (session.retired || session.streamEnded) {
    failDeferredPrompts(session, session.retired ? retiredError() : startupError(session))
    return
  }
  const next = session.deferredPrompts.shift()
  if (next === undefined) return
  session.pendingPrompt = next.pending
  try {
    await dispatchPrompt(session, next.input)
  } catch (cause) {
    if (session.pendingPrompt === next.pending) session.pendingPrompt = undefined
    next.pending.reject(cause)
  }
}

export const failDeferredPrompts = (session: ClaudeSession, cause: unknown): void => {
  const pending = session.deferredPrompts.splice(0)
  for (const prompt of pending) prompt.pending.reject(cause)
}

export const ensureTurnStarted = (
  session: ClaudeSession,
  initiatedBy: "user" | "agent"
): Promise<void> => {
  if (session.turnActive) return Promise.resolve()
  session.turnActive = true
  session.requestInFlight = true
  session.deferredTaskResult = undefined
  session.awaitingRecoveryResult = false
  session.rootReplyComplete = false
  session.turnCompletion = deferred<void>()
  session.turnId = randomUUID()
  session.initiatedBy = initiatedBy
  session.pendingTaskWakes.length = 0
  session.truncationCount = 0
  session.transientRetries = 0
  session.streamRecoveries = 0
  session.lastAssistantError = undefined
  session.lastErrorText = undefined
  session.lastUsageLimitText = undefined
  return session.emit({
    kind: "session.updated",
    payload: { initiatedBy, turnId: session.turnId, turnState: "started" },
    subjectId: session.key
  })
}

export const ensureObservedTurnStarted = (session: ClaudeSession): Promise<void> => {
  if (session.turnActive) return Promise.resolve()
  const hasQueuedUserCommand = session.pendingUserCommands > 0
  if (hasQueuedUserCommand) session.pendingUserCommands -= 1
  const initiatedBy = session.pendingPrompt !== undefined || hasQueuedUserCommand ? "user" : "agent"
  if (initiatedBy === "agent") recordTaskWakes(session)
  return ensureTurnStarted(session, initiatedBy)
}

export { dispatchPrompt }
