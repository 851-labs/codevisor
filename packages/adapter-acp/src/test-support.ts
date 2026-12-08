import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeClaudeProvider } from "@codevisor/adapter-claude"
import { makeCodexProvider } from "@codevisor/adapter-codex"
import {
  AgentRuntimeError,
  makeAgentRuntime,
  normalizePromptInput,
  type AgentRuntimeConfig,
  type PromptInput,
  type RuntimeEmit,
  type RuntimeEvent
} from "@codevisor/agent-runtime"
import { isRecord } from "@codevisor/api"
import type { SessionConfigOption } from "@codevisor/api"
import { Effect } from "effect"

import {
  makeAcpProvider,
  type AcpAgentConnection,
  type AcpConnector,
  type AcpHarnessLaunchRequest
} from "./index.js"

export interface AcpRuntimeTestConfig extends AgentRuntimeConfig {
  readonly connector?: AcpConnector
  readonly launchFilesDirectory?: string
}

const sharedLaunchFilesDirectory = mkdtempSync(join(tmpdir(), "codevisor-acp-launch-"))

export const makeAcpAgentRuntime = ({
  connector,
  launchFilesDirectory = sharedLaunchFilesDirectory,
  ...config
}: AcpRuntimeTestConfig = {}) =>
  makeAgentRuntime({
    ...config,
    providerFactories: [
      (env) =>
        makeAcpProvider(env, {
          launchFilesDirectory,
          ...(connector === undefined ? {} : { connector })
        }),
      (env) => makeClaudeProvider(env),
      (env) => makeCodexProvider(env)
    ]
  })

export const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> => Effect.runPromise(effect)

export class FakeConnection implements AcpAgentConnection {
  readonly created: Array<string> = []
  readonly loaded: Array<readonly [string, string]> = []
  readonly prompts: Array<readonly [string, string]> = []
  readonly cancellations: Array<string> = []
  readonly modes: Array<readonly [string, string]> = []
  readonly configs: Array<readonly [string, string, string]> = []
  readonly deleted: Array<string> = []
  readonly deleteSession?: (sessionId: string) => Effect.Effect<void, AgentRuntimeError>
  closeCount = 0
  failClose = false
  processExited = false
  readonly exited = (): boolean => this.processExited
  canLoadSession?: boolean
  agentInfo?: {
    readonly name?: string
    readonly version?: string
    readonly protocolVersion?: number
  }
  readonly listSessions = () =>
    Effect.succeed([{ cwd: "/repo", sessionId: "native-session", title: "Harness title" }])

  constructor(
    readonly request: AcpHarnessLaunchRequest,
    readonly emit: RuntimeEmit
  ) {
    this.failClose = request.cwd.includes("fail-close")
    if (request.cwd.includes("deletes-sessions")) {
      this.deleteSession = (sessionId) => Effect.sync(() => void this.deleted.push(sessionId))
    }
  }

  probeAuth(): Effect.Effect<
    {
      readonly state: "notRequired"
      readonly methods: []
      readonly canLogout: false
    },
    AgentRuntimeError
  > {
    if (this.request.env.HANG_AUTH === "1") return Effect.never
    return Effect.succeed({ canLogout: false, methods: [], state: "notRequired" })
  }

  authenticate(_methodId: string): Effect.Effect<void, AgentRuntimeError> {
    return Effect.void
  }

  readonly logout: Effect.Effect<void, AgentRuntimeError> = Effect.void

  createSession(cwd: string): Effect.Effect<
    {
      readonly sessionId: string
      readonly configOptions: []
    },
    AgentRuntimeError
  > {
    if (cwd.includes("hang-inspection")) return Effect.never
    if (cwd.includes("fail-inspection")) {
      return Effect.fail(
        new AgentRuntimeError({ message: "Inspection setup failed", operation: "createSession" })
      )
    }
    return Effect.sync(() => {
      this.created.push(cwd)
      return { configOptions: [], sessionId: `agent-${this.request.harnessId}-1` }
    })
  }

  loadSession(
    sessionId: string,
    cwd: string
  ): Effect.Effect<{ readonly sessionId: string; readonly configOptions: [] }, AgentRuntimeError> {
    if (cwd.includes("fail-load")) {
      return Effect.fail(
        new AgentRuntimeError({ message: "Session load failed", operation: "loadSession" })
      )
    }
    return Effect.sync(() => {
      this.loaded.push([sessionId, cwd])
      return { configOptions: [], sessionId }
    })
  }

  prompt(
    sessionId: string,
    input: string | PromptInput
  ): Effect.Effect<{ readonly stopReason: string }, AgentRuntimeError> {
    return Effect.promise(async () => {
      const { text } = normalizePromptInput(input)
      this.prompts.push([sessionId, text])
      await this.emit(conversationEvent(sessionId, "user", text))
      await this.emit(conversationEvent(sessionId, "assistant", `Echo: ${text}`))
      return { stopReason: "end_turn" }
    })
  }

  cancel(sessionId: string): Effect.Effect<void, AgentRuntimeError> {
    return Effect.sync(() => {
      this.cancellations.push(sessionId)
    })
  }

  setMode(sessionId: string, modeId: string): Effect.Effect<void, AgentRuntimeError> {
    return Effect.sync(() => {
      this.modes.push([sessionId, modeId])
    })
  }

  setConfigOption(
    sessionId: string,
    configId: string,
    value: string
  ): Effect.Effect<ReadonlyArray<SessionConfigOption>, AgentRuntimeError> {
    return Effect.sync(() => {
      this.configs.push([sessionId, configId, value])
      return [{ currentValue: value, id: configId, name: configId, options: [] }]
    })
  }

  readonly close: Effect.Effect<void, AgentRuntimeError> = Effect.sync(() => {
    this.closeCount += 1
    if (this.failClose) {
      throw new Error("close failed")
    }
  })
}

export const makeConnector = (
  options: { readonly canLoadSession?: boolean } = {}
): AcpConnector & {
  readonly connections: ReadonlyArray<FakeConnection>
  readonly requests: ReadonlyArray<AcpHarnessLaunchRequest>
} => {
  const connections: Array<FakeConnection> = []
  const requests: Array<AcpHarnessLaunchRequest> = []
  return {
    connections,
    requests,
    connect: (request, emit) =>
      Effect.sync(() => {
        requests.push(request)
        const connection = new FakeConnection(request, emit)
        if (options.canLoadSession !== undefined) connection.canLoadSession = options.canLoadSession
        connections.push(connection)
        return connection
      })
  }
}

export const payloadString = (event: RuntimeEvent, key: string): string | undefined => {
  const value = isRecord(event.payload) ? event.payload[key] : undefined
  return typeof value === "string" ? value : undefined
}

export const conversationEvent = (
  sessionId: string,
  role: "user" | "assistant",
  text: string
): RuntimeEvent => ({
  kind: "session.output",
  payload: { role, text },
  subjectId: sessionId
})
