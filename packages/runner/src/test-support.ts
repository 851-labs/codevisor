import {
  AgentRuntimeError,
  makeAgentRuntime,
  type AgentProvider,
  type AgentRuntimeService,
  type AgentSessionHandle,
  type HarnessAccountContext,
  type PromptInput,
  type ProviderEnvironment,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { onTestFinished } from "vitest"

import type { RunnerTransport } from "./protocol.js"
import { serveRunner, type RunnerHost } from "./runner-host.js"
import { makeRunnerRuntime, type RunnerRuntime } from "./runner-runtime.js"

export interface FakeHarness {
  readonly prompt: (turn: FakeTurn) => Promise<string>
  readonly created?: (session: FakeSession) => void
}

export interface FakeTurn {
  readonly input: PromptInput
  readonly emit: (title: string) => Promise<void>
  readonly account: HarnessAccountContext | undefined
  readonly signal: AbortSignal
}

export interface FakeSession {
  readonly env: NodeJS.ProcessEnv
  readonly account: HarnessAccountContext | undefined
}

export interface RunnerFixture {
  readonly runtime: RunnerRuntime
  readonly runners: ReadonlyArray<{ readonly stop: () => void }>
}

export const runnerFixture = (
  harness: FakeHarness,
  launchEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv = (env) => env
): RunnerFixture =>
  connectedRunner(
    (host) =>
      makeAgentRuntime({
        env: { PATH: "/bin" },
        providerFactories: [(environment) => fakeProvider(environment, harness)],
        launchEnvironment: host.launchEnvironment
      }),
    launchEnvironment
  )

export const connectedRunner = (
  makeRuntime: (host: RunnerHost) => AgentRuntimeService,
  launchEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv = (env) => env
): RunnerFixture => {
  const runners: Array<{ readonly stop: () => void }> = []
  const runtime = makeRunnerRuntime({
    connect: () => {
      const [server, runner] = memoryTransportPair()
      serveRunner(runner, makeRuntime)
      runners.push({ stop: runner.close })
      return server
    },
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment,
    onFault: () => undefined,
    log: () => undefined
  })
  onTestFinished(() => runtime.close())
  return { runtime, runners }
}

export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)

const memoryTransportPair = (): readonly [RunnerTransport, RunnerTransport] => {
  const left = memoryEnd()
  const right = memoryEnd()
  left.peer = right
  right.peer = left
  return [left.transport, right.transport]
}

interface MemoryEnd {
  peer: MemoryEnd | undefined
  readonly listeners: Array<(message: unknown) => void>
  readonly closeListeners: Array<() => void>
  open: boolean
  readonly transport: RunnerTransport
}

const memoryEnd = (): MemoryEnd => {
  const end: MemoryEnd = {
    peer: undefined,
    listeners: [],
    closeListeners: [],
    open: true,
    transport: {
      send: (message) => {
        const peer = end.peer
        const copy: unknown = JSON.parse(JSON.stringify(message))
        queueMicrotask(() => {
          if (end.open && peer?.open === true) for (const listener of peer.listeners) listener(copy)
        })
      },
      onMessage: (listener) => end.listeners.push(listener),
      onClose: (listener) => end.closeListeners.push(listener),
      close: () => {
        closeEnd(end)
        if (end.peer !== undefined) closeEnd(end.peer)
      }
    }
  }
  return end
}

const closeEnd = (end: MemoryEnd): void => {
  if (!end.open) return

  end.open = false
  for (const listener of end.closeListeners) listener()
}

const fakeProvider = (environment: ProviderEnvironment, harness: FakeHarness): AgentProvider => ({
  id: "claude",
  readiness: () => ({ state: "ready" }),
  createSession: (_definition, cwd, emit, account) =>
    Effect.promise(async () => {
      const env = await environment.envFor(cwd)
      harness.created?.({ env, account })
      return {
        metadata: { sessionId: "agent-1", configOptions: [] },
        handle: fakeHandle(harness, emit, account)
      }
    }),
  loadSession: () => Effect.die(new Error("The fake harness can't load sessions"))
})

const fakeHandle = (
  harness: FakeHarness,
  emit: RuntimeEmit,
  account: HarnessAccountContext | undefined
): AgentSessionHandle => ({
  prompt: (input) =>
    Effect.tryPromise({
      try: async (signal) => {
        const stopReason = await harness.prompt({
          input: typeof input === "string" ? { text: input } : input,
          emit: (title) =>
            emit({ kind: "session.updated", subjectId: "agent-1", payload: { title } }),
          account,
          signal
        })
        return { stopReason }
      },
      catch: (cause) =>
        cause instanceof AgentRuntimeError
          ? cause
          : new AgentRuntimeError({ operation: "prompt", message: String(cause) })
    }),
  cancel: Effect.succeed({ runtimeState: "reusable" }),
  setMode: () => Effect.void,
  setConfigOption: () => Effect.succeed([]),
  close: Effect.void
})
