import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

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
  type RuntimeEmit,
  type RuntimeEventSink,
  routedEventSink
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

import type { EventReceipts } from "./event-inbox.js"
import { openEventJournal, type EventJournal } from "./event-journal.js"
import type { RunnerTransport } from "./protocol.js"
import { acceptChannels } from "./resumable-channel.js"
import { makeEventDelivery } from "./runner-events.js"
import { hostRunner, type RunnerHost, type RunnerServices } from "./runner-host.js"
import { connectRunner, type Runner, type RunnerOptions } from "./runner-runtime.js"
import { decodeMessage, encodeMessage } from "./wire-frames.js"

export interface FakeHarness {
  readonly prompt: (turn: FakeTurn) => Promise<string>
  readonly created?: (session: FakeSession) => void
}

export interface FakeTurn {
  readonly input: PromptInput
  readonly emit: (update: string | Readonly<Record<string, unknown>>) => Promise<void>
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
  readonly journal: () => EventJournal
  readonly routed: (sink: RuntimeEventSink) => RuntimeEventSink
}

export interface StartedRunner {
  readonly accept: (raw: RunnerTransport) => void
  readonly drop: () => void
  readonly stop: () => void
  readonly stopped: () => boolean
}

export const startTestRunner = (
  makeServices: (host: RunnerHost) => RunnerServices,
  journal: EventJournal
): StartedRunner => {
  const host = hostRunner(makeServices, makeEventDelivery(journal))
  const channels = acceptChannels((channel) => host.serve(channel))
  const raws: Array<RunnerTransport> = []
  let stopped = false
  return {
    accept: (raw) => {
      if (stopped) {
        raw.close()
        return
      }
      raws.push(raw)
      channels.accept(raw)
    },
    drop: () => {
      for (const raw of raws.splice(0)) raw.close()
    },
    stop: () => {
      stopped = true
      channels.end()
      for (const raw of raws.splice(0)) raw.close()
    },
    stopped: () => stopped
  }
}

export interface FixtureOptions extends Partial<
  Pick<RunnerOptions, "terminalEnvironment" | "desktopResumed" | "onTerminalsRestoring">
> {
  readonly launchEnvironment?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  readonly makeTerminals?: (host: RunnerHost) => TerminalManager
  readonly saveTerminals?: () => void
  readonly checkouts?: CheckoutService
  readonly files?: FileService
  readonly journal?: () => EventJournal
  readonly reconnect?: boolean
  readonly receipts?: EventReceipts
}

export const runnerFixture = (
  harness: FakeHarness,
  launchEnvironment: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv = (env) => env,
  options: Pick<FixtureOptions, "journal" | "reconnect" | "receipts"> = {}
): RunnerFixture =>
  connectedRunner(
    (host) =>
      makeAgentRuntime({
        env: { PATH: "/bin" },
        providerFactories: [(environment) => fakeProvider(environment, harness)],
        launchEnvironment: host.launchEnvironment
      }),
    { ...options, launchEnvironment }
  )

export const connectedRunner = (
  makeRuntime: (host: RunnerHost) => AgentRuntimeService,
  options: FixtureOptions = {}
): RunnerFixture => {
  const runners: StartedRunner[] = []
  const sharedJournal = options.journal === undefined ? testJournal() : undefined
  let latestJournal = sharedJournal
  const journalFor = (): EventJournal => {
    latestJournal = options.journal?.() ?? sharedJournal ?? testJournal()
    return latestJournal
  }
  const makeServices = (host: RunnerHost): RunnerServices => ({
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
  })
  const dial = (instance: StartedRunner): RunnerTransport => {
    const [server, runnerEnd] = memoryTransportPair()
    instance.accept(runnerEnd)
    return server
  }
  const runner = connectRunner({
    lateEventsFolder: temporaryDirectory("runner-late-"),
    connect: () => {
      const instance = startTestRunner(makeServices, journalFor())
      runners.push(instance)
      return dial(instance)
    },
    ...(options.reconnect === true
      ? {
          reconnect: () => {
            const latest = runners.at(-1)
            if (latest === undefined || latest.stopped()) throw new Error("No runner to reach")
            return dial(latest)
          },
          reconnectDelayMs: 5
        }
      : {}),
    refreshLocalEnvironment: () => Promise.resolve(),
    launchEnvironment: options.launchEnvironment ?? ((env) => env),
    terminalEnvironment: options.terminalEnvironment ?? ((env) => env),
    desktopResumed: options.desktopResumed ?? (() => Promise.resolve()),
    onTerminalsRestoring: options.onTerminalsRestoring ?? (() => undefined),
    onFault: () => undefined,
    log: () => undefined
  })
  onTestFinished(() => runner.close())
  const sinks = new Map<string, RuntimeEventSink>()
  runner.events.deliverTo({
    sinkFor: (route) => sinks.get(route),
    exists: () => Promise.resolve(true),
    onSkipped: () => undefined,
    onLate: () => undefined,
    receipts: options.receipts ?? memoryReceipts()
  })
  return {
    runtime: runner.agents,
    terminals: runner.terminals,
    runner,
    runners,
    journal: () => latestJournal ?? journalFor(),
    routed: (sink) => {
      const route = `chat-${String(sinks.size + 1)}`
      sinks.set(route, sink)
      return routedEventSink(route, sink)
    }
  }
}

export const temporaryDirectory = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

export const testJournal = (): EventJournal => {
  const directory = mkdtempSync(join(tmpdir(), "runner-journal-"))
  const journal = openEventJournal(directory, { sync: (_fd, done) => done(null) })
  onTestFinished(() => {
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return journal
}

export const memoryReceipts = (): EventReceipts & {
  readonly stored: Map<string, Map<string, number>>
} => {
  const stored = new Map<string, Map<string, number>>()
  return {
    stored,
    applied: (journal) => Promise.resolve(new Map(stored.get(journal))),
    record: (journal, route, seq) => {
      const routes = stored.get(journal) ?? new Map<string, number>()
      routes.set(route, seq)
      stored.set(journal, routes)
    }
  }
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

export const memoryTransportPair = (): readonly [RunnerTransport, RunnerTransport] => {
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
          emit: (update) =>
            emit({
              kind: "session.updated",
              subjectId: "agent-1",
              payload: typeof update === "string" ? { title: update } : update
            }),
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
  readHarnessFingerprint: () => Effect.die("unused"),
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
