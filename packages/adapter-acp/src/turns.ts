import { randomUUID } from "node:crypto"

import {
  adapterPromise,
  clampFailureDetail,
  harnessFailureStop,
  redactSecrets,
  turnUsageObserved,
  type AgentRuntimeError,
  type AgentSessionHandle,
  type HarnessAccountContext,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import { Deferred, Effect, Option } from "effect"

import type { AcpAgentConnection, AcpPromptResult } from "./connection.js"
import { isGenericConnectionClose, turnLifecycleEvent } from "./internal.js"

const withSignInDetail = (result: AcpPromptResult, harnessName: string): AcpPromptResult => {
  if (result.stopKind !== "authRequired" || result.stopDetail !== undefined) return result
  return { ...result, stopDetail: `${harnessName} isn't signed in. Sign in to continue.` }
}

interface Turn {
  readonly force: Deferred.Deferred<void>
  readonly finished: Deferred.Deferred<void>
  cancelling: boolean
}

const cancelled: AcpPromptResult = { stopReason: "cancelled" }

const exitResult = (cause: AgentRuntimeError, name: string): AcpPromptResult => {
  if (cause.authRequired) return { stopReason: "end_turn", stopKind: "authRequired" }
  const detail = clampFailureDetail(redactSecrets(cause.message))
  const message =
    detail && !isGenericConnectionClose(detail)
      ? detail
      : `${name} disconnected before finishing this turn.`
  return { stopReason: "end_turn", ...harnessFailureStop({ message }) }
}

const makeAcpTurns = (
  connection: Pick<AcpAgentConnection, "prompt" | "cancel" | "exited">,
  sessionId: string,
  emit: RuntimeEmit,
  harnessName: string,
  account?: HarnessAccountContext,
  graceMs = 1500
): Pick<AgentSessionHandle, "prompt" | "cancel"> => {
  const active = new Set<Turn>()
  const open = Effect.gen(function* () {
    const turn = {
      force: yield* Deferred.make<void>(),
      finished: yield* Deferred.make<void>(),
      cancelling: false
    }
    active.add(turn)
    return turn
  })

  return {
    prompt: (input) =>
      Effect.acquireUseRelease(
        open,
        (turn: Turn) =>
          Effect.gen(function* () {
            const turnId = randomUUID()
            yield* adapterPromise("promptTurnStart", () =>
              emit(turnLifecycleEvent(sessionId, turnId, "started"))
            )
            const send = Effect.gen(function* () {
              const beforeTurn = account?.beforeTurn
              if (beforeTurn) yield* Effect.promise(() => beforeTurn().catch(() => undefined))
              if (turn.cancelling) return cancelled
              return yield* connection.prompt(sessionId, input).pipe(
                Effect.catch((cause) => {
                  if (!connection.exited?.()) return Effect.fail(cause)
                  return Effect.succeed(
                    turn.cancelling ? cancelled : exitResult(cause, harnessName)
                  )
                })
              )
            })
            const result = yield* Effect.raceFirst(
              send,
              Deferred.await(turn.force).pipe(Effect.as(cancelled))
            )
            const tokens = result.tokens
            if (tokens !== undefined) {
              yield* adapterPromise("promptTurnUsage", () =>
                emit(turnUsageObserved(sessionId, tokens))
              )
            }
            yield* adapterPromise("promptTurnEnd", () =>
              emit(
                turnLifecycleEvent(
                  sessionId,
                  turnId,
                  "ended",
                  withSignInDetail(result, harnessName)
                )
              )
            )
            return result
          }),
        (turn) =>
          Effect.gen(function* () {
            active.delete(turn)
            yield* Deferred.succeed(turn.finished, undefined)
          })
      ),
    cancel: Effect.gen(function* () {
      const turns = Array.from(active)
      for (const turn of turns) turn.cancelling = true
      const finished = Effect.forEach(turns, (turn) => Deferred.await(turn.finished), {
        discard: true
      })
      const stopped = yield* connection.cancel(sessionId).pipe(
        Effect.andThen(finished),
        Effect.timeoutOption(graceMs),
        Effect.catch((cause) =>
          connection.exited?.() ? Effect.succeed(Option.none()) : Effect.fail(cause)
        )
      )
      if (Option.isSome(stopped) && !connection.exited?.())
        return { runtimeState: "reusable" as const }
      for (const turn of turns) yield* Deferred.succeed(turn.force, undefined)
      yield* finished
      return { runtimeState: "retire" as const }
    })
  }
}

export { makeAcpTurns }
