import { AgentRuntimeError, type AgentRuntimeService } from "@codevisor/agent-runtime"
import type { TerminalError } from "@codevisor/terminal"
import { Effect, Result } from "effect"

import type { ClientMessage, RunnerMethod, RuntimeErrorFields } from "./protocol.js"
import { AGENT_METHODS } from "./protocol.js"
import type { Outbox } from "./runner-callbacks.js"
import { runnerMethods, type MethodContext } from "./runner-methods.js"
import { ServiceFailure } from "./runner-service-methods.js"
import { describeThrown } from "./thrown-errors.js"

export interface Requests {
  readonly handle: (message: Extract<ClientMessage, { type: "request" }>) => Promise<void>
  readonly abort: (id: number) => void
  readonly abortAll: () => void
}

export const makeRequests = (
  runtime: AgentRuntimeService,
  outbox: Outbox,
  context: MethodContext
): Requests => {
  const running = new Map<number, AbortController>()
  const loaded = makeLoadedPublisher(runtime, outbox)

  return {
    handle: async ({ id, method, params }) => {
      const controller = new AbortController()
      running.set(id, controller)
      const answer = await answerFor(context, method, params, controller.signal)
      running.delete(id)
      if (agentMethod(method)) loaded.publishChanges()
      outbox.send({ type: "response", id, ...answer })
    },
    abort: (id) => running.get(id)?.abort(),
    abortAll: () => {
      for (const controller of running.values()) controller.abort()
    }
  }
}

type Answer = { readonly result: unknown } | { readonly error: RuntimeErrorFields }

type UntypedMethod = (
  context: MethodContext,
  params: unknown
) => Effect.Effect<unknown, MethodFailure>

type MethodFailure = AgentRuntimeError | TerminalError | ServiceFailure

const agentMethodNames: ReadonlySet<RunnerMethod> = new Set(AGENT_METHODS)
const agentMethod = (method: RunnerMethod): boolean => agentMethodNames.has(method)

const answerFor = async (
  context: MethodContext,
  method: RunnerMethod,
  params: unknown,
  signal: AbortSignal
): Promise<Answer> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const run = runnerMethods[method] as UntypedMethod
  try {
    const result = await Effect.runPromise(Effect.result(run(context, params)), { signal })
    if (Result.isSuccess(result)) return { result: result.success }
    return { error: errorFields(result.failure) }
  } catch (cause) {
    return { error: { operation: method, message: messageOf(cause) } }
  }
}

const makeLoadedPublisher = (runtime: AgentRuntimeService, outbox: Outbox) => {
  let published = "[]"
  return {
    publishChanges: () => {
      const sessions = runtime.loadedAgentSessions()
      const text = JSON.stringify(sessions)
      if (text === published) return

      published = text
      outbox.send({ type: "loaded", sessions })
    }
  }
}

const errorFields = (error: MethodFailure): RuntimeErrorFields => {
  if (error instanceof AgentRuntimeError) return runtimeErrorFields(error)
  if (error instanceof ServiceFailure)
    return {
      operation: error.operation,
      message: error.message,
      thrown: describeThrown(error.thrown)
    }

  return { operation: error.operation, message: error.message }
}

const runtimeErrorFields = (error: AgentRuntimeError): RuntimeErrorFields => ({
  operation: error.operation,
  message: error.message,
  ...(error.authRequired === undefined ? {} : { authRequired: error.authRequired }),
  ...(error.conversationMissing === undefined
    ? {}
    : { conversationMissing: error.conversationMissing }),
  ...(error.timedOut === undefined ? {} : { timedOut: error.timedOut })
})

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
