import type {
  HarnessDefinition,
  InterruptedTurnResume,
  ProviderEnvironment,
  RuntimeEvent,
  ToolGatewayConfig
} from "@codevisor/agent-runtime"
import { Effect } from "effect"

import type { CodexClient, CodexSpawnRequest } from "./client.js"
import { isRecord } from "./internal.js"
import { makeCodexProvider } from "./provider.js"

export const run = <A>(effect: Effect.Effect<A, unknown>): Promise<A> => Effect.runPromise(effect)

export const definition: HarnessDefinition = {
  detectBinaries: ["codex"],
  id: "codex",
  name: "Codex",
  provider: "codex",
  symbolName: "chevron.left.forwardslash.chevron.right"
}

export const environment: ProviderEnvironment = {
  env: { PATH: "/bin" },
  envFor: () => Promise.resolve(environment.env),
  executableExists: (name) => name === "codex",
  locateExecutable: (name) => (name === "codex" ? "/bin/codex" : undefined)
}

export const recordOf = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) throw new Error(`Expected an object, got ${JSON.stringify(value)}`)
  return value
}

export const stringOf = (value: unknown): string => {
  if (typeof value !== "string") throw new Error(`Expected a string, got ${JSON.stringify(value)}`)
  return value
}

export const replyAs = <T>(reply: Promise<unknown>): Promise<T> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return reply as Promise<T>
}

export const payloadOf = (event: RuntimeEvent | undefined): Record<string, unknown> =>
  recordOf(event?.payload)

export const payloadField = (event: RuntimeEvent, key: string): unknown =>
  isRecord(event.payload) ? event.payload[key] : undefined

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined

const optionalNumber = (value: unknown): number | null => (typeof value === "number" ? value : null)

export class FakeCodexClient implements CodexClient {
  readonly requests: Array<{ method: string; params: unknown }> = []
  private readonly requestWaiters: Array<{ method: string; resolve: () => void }> = []
  readonly notifications: Array<{ method: string; params: unknown }> = []
  private notificationHandler: ((method: string, params: unknown) => void) | undefined
  private closeHandler: ((error: Error) => void) | undefined
  private requestHandler:
    | ((method: string, params: unknown, signal: AbortSignal) => Promise<unknown>)
    | undefined
  closed = false
  killed = false
  failResume = false
  failCompaction = false
  startModel = "gpt-5.2-codex"
  listedThreads: Array<Record<string, unknown>> = []
  listedSkills: Array<Record<string, unknown>> | undefined
  threadName: string | null = null
  account: unknown
  threadPreview = ""
  goal:
    | {
        createdAt: number
        objective: string
        status: string
        threadId: string
        timeUsedSeconds: number
        tokenBudget: number | null
        tokensUsed: number
        updatedAt: number
      }
    | undefined

  request<T>(method: string, params?: unknown): Promise<T> {
    return replyAs<T>(this.reply(method, params))
  }

  protected async reply(method: string, params?: unknown): Promise<unknown> {
    this.requests.push({ method, params })
    try {
      switch (method) {
        case "initialize":
        case "account/login/start":
          return {}
        case "thread/start":
          return { model: this.startModel, thread: { id: "thread-new" } }
        case "thread/fork":
          return { model: this.startModel, thread: { id: "thread-fork" } }
        case "thread/resume":
          if (this.failResume) {
            throw new Error("thread not found")
          }
          return { model: this.startModel, thread: { id: "thread-resumed" } }
        case "thread/list":
          return { data: this.listedThreads, nextCursor: null }
        case "thread/read":
          return {
            thread: {
              id: "thread-new",
              name: this.threadName,
              preview: this.threadPreview
            }
          }
        case "turn/start":
          return { turn: { id: "turn-1", status: "inProgress" } }
        case "turn/interrupt":
          return {}
        case "thread/backgroundTerminals/terminate":
          return { terminated: true }
        case "thread/compact/start":
          if (this.failCompaction) throw new Error("nothing to compact")
          return {}
        case "turn/steer":
          return { turnId: recordOf(params).expectedTurnId }
        case "account/read":
          if (this.account === undefined) throw new Error(`Unexpected request: ${method}`)
          return this.account
        case "thread/goal/set": {
          const update = recordOf(params)
          this.goal = {
            createdAt: this.goal?.createdAt ?? 1_700_000_000,
            objective:
              optionalString(update.objective) ?? this.goal?.objective ?? "existing objective",
            status: optionalString(update.status) ?? this.goal?.status ?? "active",
            threadId: "thread-new",
            timeUsedSeconds: this.goal?.timeUsedSeconds ?? 0,
            tokenBudget:
              "tokenBudget" in update
                ? optionalNumber(update.tokenBudget)
                : (this.goal?.tokenBudget ?? null),
            tokensUsed: this.goal?.tokensUsed ?? 0,
            updatedAt: 1_700_000_100
          }
          return { goal: this.goal }
        }
        case "thread/goal/clear": {
          const cleared = this.goal !== undefined
          this.goal = undefined
          return { cleared }
        }
        case "skills/list":
          if (this.listedSkills === undefined) throw new Error(`Unexpected request: ${method}`)
          return { data: [{ cwd: "/tmp/project", errors: [], skills: this.listedSkills }] }
        case "model/list":
          return {
            data: [
              {
                defaultReasoningEffort: "medium",
                description: "",
                displayName: "GPT-5.2 Codex",
                hidden: false,
                id: "gpt-5.2-codex",
                model: "gpt-5.2-codex",
                serviceTiers: [
                  { description: "Faster processing", id: "priority", name: "Priority" }
                ],
                supportedReasoningEfforts: [
                  { description: "", reasoningEffort: "low" },
                  { description: "", reasoningEffort: "medium" },
                  { description: "", reasoningEffort: "xhigh" }
                ]
              },
              {
                defaultReasoningEffort: "high",
                description: "",
                displayName: "GPT-5.5",
                hidden: false,
                id: "gpt-5.5",
                model: "gpt-5.5",
                supportedReasoningEfforts: [
                  { description: "", reasoningEffort: "medium" },
                  { description: "", reasoningEffort: "high" }
                ]
              },
              {
                displayName: "Hidden model",
                hidden: true,
                id: "secret",
                model: "secret"
              }
            ]
          }
        default:
          throw new Error(`Unexpected request: ${method}`)
      }
    } finally {
      const waiter = this.requestWaiters.find((candidate) => candidate.method === method)
      if (waiter !== undefined) {
        this.requestWaiters.splice(this.requestWaiters.indexOf(waiter), 1)
        waiter.resolve()
      }
    }
  }

  nextRequest(method: string): Promise<void> {
    return new Promise((resolve) => this.requestWaiters.push({ method, resolve }))
  }

  notify(method: string, params?: unknown): void {
    this.notifications.push({ method, params })
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notificationHandler = handler
  }

  onRequest(
    handler: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
  ): void {
    this.requestHandler = handler
  }

  onClose(handler: (error: Error) => void): void {
    this.closeHandler = handler
  }

  close(): void {
    this.closed = true
  }

  killAndWait = async (): Promise<void> => {
    this.killed = true
    this.exit(new Error("codex app-server exited"))
  }

  emit(method: string, params: unknown): void {
    this.notificationHandler?.(method, params)
  }

  exit(error: Error): void {
    this.closeHandler?.(error)
  }

  async serverRequest(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.requestHandler === undefined) throw new Error("no request handler")
    return this.requestHandler(method, params, signal ?? new AbortController().signal)
  }
}

export const DEFAULT_CODEX_CONFIG_TOML = `
[mcp_servers.node_repl]
command = "/Applications/ChatGPT.app/node_repl"

[mcp_servers."computer-use"]
command = "/Applications/ChatGPT.app/computer-use"

[mcp_servers.cua_repl]
command = "/Applications/ChatGPT.app/cua_repl"
`

export const setup = async (
  options: {
    failResume?: boolean
    resume?: string
    startModel?: string
    configSelections?: Readonly<Record<string, string>>
    listedSkills?: Array<Record<string, unknown>>
    toolGateway?: ToolGatewayConfig
    codexConfigToml?: string | null
    bot?: boolean
    forkFrom?: string
    resumeInterruptedTurn?: InterruptedTurnResume
  } = {}
) => {
  const client = new FakeCodexClient()
  client.failResume = options.failResume ?? false
  client.startModel = options.startModel ?? "gpt-5.2-codex"
  client.listedSkills = options.listedSkills
  const spawns: Array<CodexSpawnRequest> = []
  const provider = makeCodexProvider(environment, {
    connector: async (request) => {
      spawns.push(request)
      return client
    },
    configFileReader: () =>
      options.codexConfigToml === null
        ? undefined
        : (options.codexConfigToml ?? DEFAULT_CODEX_CONFIG_TOML)
  })
  const events: Array<RuntimeEvent> = []
  const waiters: Array<{
    readonly matches: (event: RuntimeEvent) => boolean
    readonly resolve: (event: RuntimeEvent) => void
  }> = []
  const emit = async (event: RuntimeEvent): Promise<void> => {
    events.push(event)
    const waiter = waiters.find((candidate) => candidate.matches(event))
    if (waiter !== undefined) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(event)
    }
  }
  const nextEvent = (matches: (event: RuntimeEvent) => boolean): Promise<RuntimeEvent> =>
    new Promise((resolve) => waiters.push({ matches, resolve }))
  const fixture = { client, events, nextEvent, provider, spawns }
  const sessionOptions = {
    ...(options.configSelections && { configSelections: options.configSelections }),
    ...(options.bot === undefined ? {} : { bot: options.bot }),
    ...(options.forkFrom === undefined ? {} : { forkFrom: options.forkFrom }),
    ...(options.resumeInterruptedTurn === undefined
      ? {}
      : { resumeInterruptedTurn: options.resumeInterruptedTurn })
  }
  if (options.resume === undefined) {
    const created = await run(
      provider.createSession(
        definition,
        "/tmp/project",
        emit,
        undefined,
        options.toolGateway,
        sessionOptions
      )
    )
    return { ...fixture, created, loaded: undefined }
  }
  const loaded = await run(
    provider.loadSession(
      definition,
      options.resume,
      "/tmp/project",
      emit,
      undefined,
      options.toolGateway,
      sessionOptions
    )
  )
  return { ...fixture, created: undefined, loaded }
}

export const UNIFIED_DIFF = [
  "--- a/release.yml",
  "+++ b/release.yml",
  "@@ -1,3 +1,4 @@",
  " keep",
  "-old",
  "+new",
  "+extra"
].join("\n")
