import { adapterPromise, isCompactPrompt, normalizePromptInput } from "@codevisor/agent-runtime"
import type { AgentSessionHandle, SetGoalUpdate } from "@codevisor/agent-runtime"
import { Effect } from "effect"

import {
  answerQuestion,
  cancelHeldTurn,
  continueHeldTurn,
  replyToQuestion
} from "./async-replies.js"
import { codexInput } from "./attachments.js"
import { emitGoalCleared, emitGoalSnapshot, sessionGoalFrom } from "./goals.js"
import { isRecord } from "./internal.js"
import { CODEX_MODES, configOptionsFor, currentCodexModelFor } from "./models.js"
import { cancelPendingQuestions } from "./questions.js"
import type { CodexSession } from "./session.js"
import { endTurnCommands } from "./turn-commands.js"
import { endNotificationTurn } from "./turn-notifications.js"
import { startCodexTurn } from "./turn-start.js"

const cancelTurn = (session: CodexSession) =>
  adapterPromise("cancel", async () => {
    const turnId = session.activeTurnId
    if (turnId === undefined) {
      cancelHeldTurn(session)
      return { runtimeState: "reusable" as const }
    }
    session.interruptRequested = true
    cancelPendingQuestions(session)
    try {
      await session.client.request("turn/interrupt", {
        threadId: session.threadId,
        turnId
      })
    } catch {}
    await endTurnCommands(session)
    return { runtimeState: "reusable" as const }
  })

export const handleFor = (session: CodexSession): AgentSessionHandle => ({
  exited: () => session.exited,
  canRelease: () =>
    session.activeTurnId === undefined &&
    session.heldTurnId === undefined &&
    session.pendingPrompt === undefined &&
    session.pendingQuestions.size === 0 &&
    session.asyncQuestion === undefined &&
    session.collabRunTurns.size === 0 &&
    session.lastEmittedGoal?.status !== "active",
  cancel: cancelTurn(session),
  pauseForRestart: adapterPromise("pauseForRestart", async () => {
    const turnId = session.activeTurnId
    const killAndWait = session.client.killAndWait
    if (turnId === undefined || killAndWait === undefined) {
      return Effect.runPromise(cancelTurn(session))
    }

    session.pausedForRestart = true
    session.interruptRequested = true
    const exiting = killAndWait()
    if (!exiting) {
      session.pausedForRestart = false
      return Effect.runPromise(cancelTurn(session))
    }
    await exiting
    await endNotificationTurn(session, { turn: { id: turnId, status: "interrupted" } })
    return { runtimeState: "retire" as const, resumesInterruptedTurn: true }
  }),
  close: adapterPromise("close", async () => {
    session.titleGenerator?.close()
    session.pendingPrompt?.resolve({ stopReason: "cancelled" })
    session.pendingPrompt = undefined
    cancelPendingQuestions(session)
    if (session.client.closeAndWait !== undefined) await session.client.closeAndWait()
    else session.client.close()
  }),
  prompt: (input) =>
    adapterPromise("prompt", async () => {
      const prompt = normalizePromptInput(input)
      if (isCompactPrompt(prompt.text)) return compactThread(session)

      session.titleGenerator?.rememberPrompt(prompt.text)
      const pending = awaitPendingPrompt(session)
      await startCodexTurn(session, codexInput(prompt, session.skills))
      return pending
    }),
  steer: (input) =>
    adapterPromise("steer", async () => {
      const turnId = session.activeTurnId
      if (session.interruptRequested) return false
      const items = codexInput(normalizePromptInput(input), session.skills)
      if (turnId === undefined) return continueHeldTurn(session, items)
      try {
        await session.client.request("turn/steer", {
          expectedTurnId: turnId,
          input: items,
          threadId: session.threadId
        })
        return true
      } catch {
        return false
      }
    }),
  setConfigOption: (configId, value) =>
    adapterPromise("setConfigOption", async () => {
      if (configId === "model") {
        session.currentModel = value
        const model = currentCodexModelFor(session)
        if (
          model !== undefined &&
          (session.currentEffort === undefined || !model.efforts.includes(session.currentEffort))
        ) {
          session.currentEffort = model.defaultEffort
        }
        session.currentSpeed = undefined
      } else if (configId === "effort") {
        session.currentEffort = value
      } else if (configId === "speed") {
        session.currentSpeed = value === "fast" ? "fast" : "standard"
      } else {
        throw new Error(`Unknown config option: ${configId}`)
      }
      const configOptions = configOptionsFor(session)
      await session.emit({
        kind: "session.updated",
        payload: { configId, configOptions, value },
        subjectId: session.key
      })
      return configOptions
    }),
  setMode: (modeId) =>
    adapterPromise("setMode", async () => {
      if (!CODEX_MODES.some((mode) => mode.id === modeId)) {
        throw new Error(`Unknown Codex mode: ${modeId}`)
      }
      session.currentModeId = modeId
      await session.emit({
        kind: "session.updated",
        payload: { modeId },
        subjectId: session.key
      })
    }),
  setGoal: (update: SetGoalUpdate) =>
    adapterPromise("setGoal", async () => {
      const response = await session.client.request("thread/goal/set", {
        threadId: session.threadId,
        ...(update.objective === undefined ? {} : { objective: update.objective }),
        ...(update.status === undefined ? {} : { status: update.status }),
        ...("tokenBudget" in update ? { tokenBudget: update.tokenBudget ?? null } : {})
      })
      const goal = sessionGoalFrom(isRecord(response) ? response.goal : undefined)
      if (goal === undefined) {
        throw new Error("codex app-server returned no goal for thread/goal/set")
      }
      await emitGoalSnapshot(session, goal)
      return goal
    }),
  clearGoal: adapterPromise("clearGoal", async () => {
    await session.client.request("thread/goal/clear", { threadId: session.threadId })
    await emitGoalCleared(session)
  }),
  answerQuestion: (questionId, answer) =>
    adapterPromise("answerQuestion", () => answerQuestion(session, questionId, answer)),
  replyToQuestion: (questionId, reply) =>
    adapterPromise("replyToQuestion", () => replyToQuestion(session, questionId, reply)),
  readContext: Effect.sync(() => session.latestContext)
})

const awaitPendingPrompt = (session: CodexSession): Promise<{ stopReason: string }> =>
  new Promise((resolve) => {
    session.pendingPrompt = { resolve }
  })

const compactThread = async (session: CodexSession): Promise<{ stopReason: string }> => {
  const pending = awaitPendingPrompt(session)
  try {
    await session.client.request("thread/compact/start", { threadId: session.threadId })
  } catch (cause) {
    session.pendingPrompt = undefined
    throw cause
  }
  return pending
}
