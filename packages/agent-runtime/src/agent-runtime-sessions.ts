import { Effect } from "effect"

import type { AgentRuntimeCore } from "./agent-runtime-core.js"
import type { AgentRuntimeService } from "./agent-runtime-types.js"
import { managedEffect } from "./managed-sessions.js"
import {
  AgentRuntimeError,
  adapterPromise,
  type AgentSessionHandle,
  type CancelResult
} from "./types.js"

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

const unsupported = (operation: string, capability: string) =>
  Effect.fail(
    new AgentRuntimeError({ operation, message: `${capability} are not supported by this harness` })
  )

export const makeAgentSessionOperations = (core: AgentRuntimeCore): AgentSessionOperations => {
  const { definitionFor, managed, sessionFor, sessions, withSessionLifecycle } = core

  type Action<A> = (handle: AgentSessionHandle) => Effect.Effect<A, AgentRuntimeError>
  const control = <A>(
    id: string,
    action: Action<A>,
    fallback?: Effect.Effect<A, AgentRuntimeError>
  ): Effect.Effect<A, AgentRuntimeError> =>
    Effect.suspend(() => {
      const chat = managed?.get(id)
      if (chat)
        return managedEffect("sessionControl", (signal) =>
          chat.control((handle) => Effect.runPromise(action(handle), { signal }))
        )
      if (fallback && !sessions.has(id)) return fallback
      return Effect.flatMap(sessionFor(id), (session) => action(session.handle))
    })

  const stopTurn = (
    sessionId: string,
    operation: "cancel" | "pauseForRestart",
    stop: (handle: AgentSessionHandle) => Effect.Effect<CancelResult, AgentRuntimeError>
  ): Effect.Effect<CancelResult, AgentRuntimeError> =>
    adapterPromise(operation, () => {
      const chat = managed?.get(sessionId)
      if (chat) return chat[operation]()
      return withSessionLifecycle(sessionId, async () => {
        const session = sessions.get(sessionId)
        if (session === undefined) {
          throw new Error(`Agent session is not loaded: ${sessionId}`)
        }
        const result = await Effect.runPromise(stop(session.handle))
        await session.chain
        if (result.runtimeState !== "retire" || sessions.get(sessionId) !== session) {
          return result
        }
        let closeFailure: unknown
        try {
          await Effect.runPromise(session.handle.close)
        } catch (cause) {
          closeFailure = cause
        } finally {
          await session.chain
          if (sessions.get(sessionId) === session) {
            sessions.delete(sessionId)
          }
        }
        if (closeFailure !== undefined) throw closeFailure
        return result
      })
    })

  return {
    prompt: (sessionId, input) =>
      Effect.suspend(() => {
        const chat = managed?.get(sessionId)
        if (chat) return managedEffect("prompt", (signal) => chat.prompt(input, { signal }))
        return Effect.flatMap(sessionFor(sessionId), (session) => session.handle.prompt(input))
      }),
    steer: (sessionId, input, steerId) =>
      control(
        sessionId,
        (handle) => handle.steer?.(input, steerId) ?? Effect.succeed(false),
        Effect.succeed(false)
      ),
    cancel: (sessionId) => stopTurn(sessionId, "cancel", (handle) => handle.cancel),
    interruptStep: (sessionId) =>
      control(
        sessionId,
        (handle) => handle.interruptStep ?? Effect.succeed(false),
        Effect.succeed(false)
      ),
    withdrawSteer: (sessionId, steerId) =>
      control(
        sessionId,
        (handle) => handle.withdrawSteer?.(steerId) ?? Effect.succeed(false),
        Effect.succeed(false)
      ),
    pauseForRestart: (sessionId) =>
      stopTurn(sessionId, "pauseForRestart", (handle) => handle.pauseForRestart ?? handle.cancel),
    closeAgentSession: (sessionId) =>
      adapterPromise("closeAgentSession", () => {
        const chat = managed?.get(sessionId)
        if (chat) return chat.close()
        return withSessionLifecycle(sessionId, async () => {
          const session = sessions.get(sessionId)
          if (session === undefined) return
          let closeFailure: unknown
          try {
            await Effect.runPromise(session.handle.close)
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
      }),
    setMode: (sessionId, modeId) => control(sessionId, (handle) => handle.setMode(modeId)),
    setConfigOption: (sessionId, configId, value) =>
      control(sessionId, (handle) => handle.setConfigOption(configId, value)),
    setGoal: (sessionId, update) =>
      control(sessionId, (handle) => handle.setGoal?.(update) ?? unsupported("setGoal", "Goals")),
    clearGoal: (sessionId) =>
      control(sessionId, (handle) => handle.clearGoal ?? unsupported("clearGoal", "Goals")),
    answerQuestion: (sessionId, questionId, answer) =>
      control(
        sessionId,
        (handle) =>
          handle.answerQuestion?.(questionId, answer) ?? unsupported("answerQuestion", "Questions")
      ),
    replyToQuestion: (sessionId, questionId, reply) =>
      control(
        sessionId,
        (handle) =>
          handle.replyToQuestion?.(questionId, reply) ?? unsupported("replyToQuestion", "Questions")
      ),
    readSessionContext: (sessionId) =>
      control(sessionId, (handle) => handle.readContext ?? Effect.succeed(undefined)),
    stopTask: (sessionId, taskId) =>
      control(sessionId, (handle) =>
        handle.stopTask === undefined
          ? Effect.succeed(false)
          : Effect.as(handle.stopTask(taskId), true)
      ),
    readTaskOutput: (sessionId, taskId, lineLimit) =>
      control(
        sessionId,
        (handle) => handle.readTaskOutput?.(taskId, lineLimit) ?? Effect.succeed(undefined)
      ),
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
