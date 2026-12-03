import { tmpdir } from "node:os"

import {
  AgentRuntimeError,
  harnessCatalog,
  makeAgentRuntime,
  type AgentProvider,
  type AgentRuntimeService,
  type AgentSessionHandle,
  type HarnessAccountContext,
  type PromptInput,
  type ProviderEnvironment,
  type RuntimeEmit
} from "@codevisor/agent-runtime"
import { makeLocalFiles, type FileService } from "@codevisor/files"
import {
  makeTerminalManager,
  type TerminalHandlers,
  type TerminalManager,
  type TerminalManagerService,
  type TerminalProcess,
  type TerminalSpawner
} from "@codevisor/terminal"
import { makeLocalCheckouts, type CheckoutService } from "@codevisor/worktrees"
import { Effect } from "effect"
import { onTestFinished } from "vitest"

import type { RunnerTransport } from "./protocol.js"
import { serveRunner, type RunnerHost, type RunnerServices } from "./runner-host.js"
import { connectRunner, type Runner, type RunnerOptions } from "./runner-runtime.js"
import { decodeMessage, encodeMessage } from "./wire-frames.js"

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
  readonly runtime: AgentRuntimeService
  readonly terminals: TerminalManagerService
  readonly runner: Runner
  readonly runners: ReadonlyArray<StartedRunner>
}

export interface StartedRunner {
  readonly stop: () => void
  readonly services: RunnerServices
}

export interface FixtureOptions extends Partial<
  Pick<RunnerOptions, "terminalEnvironment" | "desktopResumed" | "onTerminalsRestoring">
> {
  readonly launchEnvironment?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  readonly makeTerminals?: (host: RunnerHost) => TerminalManager
  readonly saveTerminals?: () => void
  readonly checkouts?: CheckoutService
  readonly files?: FileService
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
    { launchEnvironment }
  )

export const connectedRunner = (
  makeRuntime: (host: RunnerHost) => AgentRuntimeService,
  options: FixtureOptions = {}
): RunnerFixture => {
  const runners: StartedRunner[] = []
  const runner = connectRunner({
    connect: () => {
      const [server, transport] = memoryTransportPair()
      const served = serveRunner(transport, (host) => ({
        runtime: makeRuntime(host),
        terminals: options.makeTerminals?.(host) ?? makeTerminalManager({ spawner: fakeSpawner() }),
        saveTerminals: options.saveTerminals ?? (() => undefined),
        checkouts:
          options.checkouts ??
          makeLocalCheckouts({
            gitEnvironment: () => Promise.resolve(process.env),
            findPullRequest: () => Promise.resolve(undefined)
          }),
        files: options.files ?? makeLocalFiles({ previewCache: tmpdir() })
      }))
      runners.push({ stop: transport.close, services: served.services })
      return server
    },
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment: options.launchEnvironment ?? ((env) => env),
    terminalEnvironment: options.terminalEnvironment ?? ((env) => env),
    desktopResumed: options.desktopResumed ?? (() => Promise.resolve()),
    onTerminalsRestoring: options.onTerminalsRestoring ?? (() => undefined),
    onFault: () => undefined,
    log: () => undefined
  })
  onTestFinished(() => runner.close())
  return { runtime: runner.agents, terminals: runner.terminals, runner, runners }
}

export interface FakeTerminalProcess extends TerminalProcess {
  readonly writes: string[]
  readonly resizes: Array<readonly [number, number]>
  readonly handlers: TerminalHandlers
}

export interface FakeSpawner extends TerminalSpawner {
  readonly processes: ReadonlyArray<FakeTerminalProcess>
}

export const fakeSpawner = (): FakeSpawner => {
  const processes: FakeTerminalProcess[] = []
  return {
    processes,
    spawn: (_request, handlers) =>
      Effect.sync(() => {
        const writes: string[] = []
        const resizes: Array<readonly [number, number]> = []
        const process: FakeTerminalProcess = {
          writes,
          resizes,
          handlers,
          write: (data) => writes.push(data),
          resize: (cols, rows) => resizes.push([cols, rows]),
          kill: () => handlers.onExit(undefined)
        }
        processes.push(process)
        return process
      })
  }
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
        const copy = decodeMessage(encodeMessage(message))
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

export const idleRuntime = (): AgentRuntimeService => ({
  catalog: harnessCatalog,
  discoverHarnesses: Effect.succeed([]),
  refreshEnvironment: Effect.void,
  refreshHarnessVersions: () => Effect.void,
  listAgentSessions: () => Effect.succeed([]),
  placeConfigValue: () => Effect.succeed(undefined),
  readHarnessUsageLimits: () => Effect.die("unused"),
  createAgentSession: () => Effect.die("unused"),
  inspectHarness: () => Effect.die("unused"),
  loadAgentSession: () => Effect.die("unused"),
  prompt: () => Effect.die("unused"),
  cancel: () => Effect.die("unused"),
  loadedAgentSessionIds: () => [],
  loadedAgentSessions: () => [],
  closeAgentSession: () => Effect.void,
  setMode: () => Effect.void,
  setConfigOption: () => Effect.succeed([]),
  setGoal: () => Effect.die("unused"),
  clearGoal: () => Effect.void,
  answerQuestion: () => Effect.void,
  replyToQuestion: () => Effect.succeed(false),
  readSessionContext: () => Effect.succeed(undefined),
  stopTask: () => Effect.succeed(false),
  readTaskOutput: () => Effect.succeed(undefined),
  probeHarnessAuth: () => Effect.die("unused"),
  authenticateHarness: () => Effect.void,
  logoutHarness: () => Effect.void
})
