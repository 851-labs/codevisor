import { Effect } from "effect"

import type { AgentRuntimeCore, ManagedSession } from "./agent-runtime-core.js"
import type { AgentRuntimeService } from "./agent-runtime-types.js"
import { endInTime, patienceFor, stopResult } from "./agent-stopping.js"
import { AgentRuntimeError, adapterPromise, type CancelResult } from "./types.js"

export type AgentSessionOperations = Pick<
  AgentRuntimeService,
  | "answerQuestion"
  | "authenticateHarness"
  | "cancel"
  | "interruptStep"
  | "withdrawSteer"
  | "clearGoal"
  | "closeAgentSession"
  | "logoutHarness"
  | "pauseForRestart"
  | "probeHarnessAuth"
  | "prompt"
  | "readSessionContext"
  | "readTaskOutput"
  | "replyToQuestion"
  | "setConfigOption"
  | "setGoal"
  | "setMode"
  | "steer"
  | "stopTask"
>

export const makeAgentSessionOperations = (core: AgentRuntimeCore): AgentSessionOperations => {
  const { definitionFor, sessionFor, sessions, untilTurnEnds, withSessionLifecycle } = core

  const stopTurn = (
    sessionId: string,
    operation: string,
    patienceMs: number,
    stop: (session: ManagedSession) => Promise<CancelResult>
  ): Effect.Effect<CancelResult, AgentRuntimeError> =>
    adapterPromise(operation, () =>
      withSessionLifecycle(sessionId, async () => {
        const session = sessions.get(sessionId)
        if (session === undefined) {
          throw new Error(`Agent session is not loaded: ${sessionId}`)
        }
        const stopped = await endInTime(session, patienceMs, () => stop(session))
        const result = stopResult(stopped)
        await session.chain
        if (result.runtimeState !== "retire" || sessions.get(sessionId) !== session) {
          return result
        }
        let closeFailure: unknown
        try {
          await endInTime(session, patienceMs, () => Effect.runPromise(session.handle.close))
        } catch (cause) {
          closeFailure = cause
        } finally {
          await session.chain
          if (sessions.get(sessionId) === session) {
            sessions.delete(sessionId)
          }
        }
        if (closeFailure !== undefined && !stopped.byForce) throw closeFailure
        return result
      })
    )

  return {
    prompt: (sessionId, input) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        return yield* session.handle.prompt(input)
      }),
    steer: (sessionId, input, steerId) =>
      Effect.suspend(() => {
        const steer = sessions.get(sessionId)?.handle.steer
        return steer === undefined ? Effect.succeed(false) : steer(input, steerId)
      }),
    cancel: (sessionId, options = {}) =>
      stopTurn(sessionId, "cancel", patienceFor(options), async (session) => {
        const stopped = await Effect.runPromise(session.handle.cancel)
        if (options.forRestart === true) await untilTurnEnds(session)
        return stopped
      }),
    interruptStep: (sessionId) =>
      Effect.suspend(() => sessions.get(sessionId)?.handle.interruptStep ?? Effect.succeed(false)),
    withdrawSteer: (sessionId, steerId) =>
      Effect.suspend(() => {
        const withdraw = sessions.get(sessionId)?.handle.withdrawSteer
        return withdraw === undefined ? Effect.succeed(false) : withdraw(steerId)
      }),
    pauseForRestart: (sessionId) =>
      stopTurn(
        sessionId,
        "pauseForRestart",
        patienceFor({ forRestart: true }),
        ({ handle }: ManagedSession) => Effect.runPromise(handle.pauseForRestart ?? handle.cancel)
      ),
    closeAgentSession: (sessionId, options) =>
      adapterPromise("closeAgentSession", () =>
        withSessionLifecycle(sessionId, async () => {
          const session = sessions.get(sessionId)
          if (session === undefined) return
          let closeFailure: unknown
          try {
            await endInTime(session, patienceFor(options), () =>
              Effect.runPromise(session.handle.close)
            )
          } catch (cause) {
            closeFailure = cause
          } finally {
            await session.chain
            if (sessions.get(sessionId) === session) {
              sessions.delete(sessionId)
            }
          }
          if (closeFailure !== undefined) throw closeFailure
        })
      ),
    setMode: (sessionId, modeId) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        return yield* session.handle.setMode(modeId)
      }),
    setConfigOption: (sessionId, configId, value) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        return yield* session.handle.setConfigOption(configId, value)
      }),
    setGoal: (sessionId, update) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const setGoal = session.handle.setGoal
        if (setGoal === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "setGoal",
              message: "Goals are not supported by this harness"
            })
          )
        }
        return yield* setGoal(update)
      }),
    clearGoal: (sessionId) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const clearGoal = session.handle.clearGoal
        if (clearGoal === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "clearGoal",
              message: "Goals are not supported by this harness"
            })
          )
        }
        return yield* clearGoal
      }),
    answerQuestion: (sessionId, questionId, answer) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const answerQuestion = session.handle.answerQuestion
        if (answerQuestion === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "answerQuestion",
              message: "Questions are not supported by this harness"
            })
          )
        }
        return yield* answerQuestion(questionId, answer)
      }),
    replyToQuestion: (sessionId, questionId, reply) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const replyToQuestion = session.handle.replyToQuestion
        if (replyToQuestion === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "replyToQuestion",
              message: "Questions are not supported by this harness"
            })
          )
        }
        return yield* replyToQuestion(questionId, reply)
      }),
    readSessionContext: (sessionId) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const readContext = session.handle.readContext
        if (readContext === undefined) return undefined
        return yield* readContext
      }),
    stopTask: (sessionId, taskId) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const stopTask = session.handle.stopTask
        if (stopTask === undefined) return false
        yield* stopTask(taskId)
        return true
      }),
    readTaskOutput: (sessionId, taskId, lineLimit) =>
      Effect.gen(function* () {
        const session = yield* sessionFor(sessionId)
        const readTaskOutput = session.handle.readTaskOutput
        if (readTaskOutput === undefined) return undefined
        return yield* readTaskOutput(taskId, lineLimit)
      }),
    probeHarnessAuth: (harnessId, account) =>
      Effect.gen(function* () {
        const { definition, provider } = yield* definitionFor(harnessId)
        if (provider.probeAuth === undefined) {
          return { state: "notRequired" as const, methods: [], canLogout: false }
        }
        return yield* provider.probeAuth(definition, account)
      }),
    authenticateHarness: (harnessId, methodId, account) =>
      Effect.gen(function* () {
        const { definition, provider } = yield* definitionFor(harnessId)
        if (provider.authenticate === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "authenticate",
              message: "Authentication is not supported by this harness"
            })
          )
        }
        return yield* provider.authenticate(definition, methodId, account)
      }),
    logoutHarness: (harnessId, account) =>
      Effect.gen(function* () {
        const { definition, provider } = yield* definitionFor(harnessId)
        if (provider.logout === undefined) {
          return yield* Effect.fail(
            new AgentRuntimeError({
              operation: "logout",
              message: "Logout is not supported by this harness"
            })
          )
        }
        return yield* provider.logout(definition, account)
      })
  }
}
