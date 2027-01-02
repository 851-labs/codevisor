import type {
  StopOptions,
  AgentSessionListOptions,
  AgentSessionMetadata,
  AgentSessionSummary,
  CancelResult,
  CreateSessionOptions,
  HarnessAuthInspection,
  HarnessFingerprint,
  PromptInput,
  PromptResult,
  QuestionAnswer,
  SetGoalUpdate,
  ToolGatewayConfig
} from "@codevisor/agent-runtime"
import {
  SessionModeState,
  type Harness,
  type HarnessUsageLimits,
  type SessionConfigOption,
  type SessionContext,
  type SessionGoal
} from "@codevisor/api"
import { Schema } from "effect"

import { StreamMessages } from "./byte-streams.js"
import { JournaledRuntimeEvent } from "./journal-records.js"
import {
  SERVICE_METHODS,
  ServiceMessages,
  type ServiceMethod,
  type ServiceRequests
} from "./service-protocol.js"
import {
  ExternalProcessCall,
  TERMINAL_CALLBACKS,
  TERMINAL_METHODS,
  TerminalMessages,
  type TerminalMethod,
  type TerminalRequests
} from "./terminal-protocol.js"
import { ThrownError } from "./thrown-errors.js"

export const AGENT_METHODS = [
  "discoverHarnesses",
  "refreshEnvironment",
  "refreshHarnessVersions",
  "listAgentSessions",
  "placeConfigValue",
  "readHarnessUsageLimits",
  "createAgentSession",
  "loadAgentSession",
  "inspectHarness",
  "readHarnessFingerprint",
  "prompt",
  "steer",
  "cancel",
  "interruptStep",
  "withdrawSteer",
  "pauseForRestart",
  "closeAgentSession",
  "setMode",
  "setConfigOption",
  "setGoal",
  "clearGoal",
  "answerQuestion",
  "replyToQuestion",
  "readSessionContext",
  "stopTask",
  "readTaskOutput",
  "probeHarnessAuth",
  "authenticateHarness",
  "logoutHarness"
] as const

export const RUNNER_METHODS = [...AGENT_METHODS, ...TERMINAL_METHODS, ...SERVICE_METHODS]

export const RUNNER_PROTOCOL = 6

export const RUNNER_CALLBACKS = [
  "beforeTurn",
  "oauthToken",
  "launchEnvironment",
  ...TERMINAL_CALLBACKS
] as const

export interface RunnerTransport {
  readonly send: (message: object) => void
  readonly onMessage: (listener: (message: unknown) => void) => void
  readonly onClose: (listener: () => void) => void
  readonly onResumed?: (listener: () => void) => void
  readonly close: () => void
}

export interface WireAccount {
  readonly ref: number
  readonly id: string
  readonly profileKind: "default" | "managed"
  readonly env?: Readonly<Record<string, string>>
  readonly unsetEnv?: ReadonlyArray<string>
  readonly beforeTurn: boolean
  readonly oauth: boolean
}

export type WireSessionOptions = Omit<CreateSessionOptions, "inspectionSteps"> & {
  readonly inspectionSteps?: number
}

interface SessionRequest {
  readonly sessionId: string
}

interface AccountRequest {
  readonly harnessId: string
  readonly account?: WireAccount
}

interface SessionStart extends AccountRequest {
  readonly cwd: string
  readonly events: string
  readonly toolGateway?: ToolGatewayConfig
  readonly sessionOptions?: WireSessionOptions
}

export interface AgentRequests extends Record<AgentMethod, Request<unknown, unknown>> {
  readonly discoverHarnesses: Request<object, ReadonlyArray<Harness>>
  readonly refreshEnvironment: Request<object, void>
  readonly refreshHarnessVersions: Request<{ readonly harnessIds: ReadonlyArray<string> }, void>
  readonly listAgentSessions: Request<
    AccountRequest & { readonly options?: AgentSessionListOptions },
    ReadonlyArray<AgentSessionSummary>
  >
  readonly placeConfigValue: Request<
    { readonly harnessId: string; readonly option: SessionConfigOption; readonly value: string },
    string | undefined
  >
  readonly readHarnessUsageLimits: Request<
    AccountRequest & { readonly cwd: string },
    HarnessUsageLimits
  >
  readonly createAgentSession: Request<SessionStart, string>
  readonly loadAgentSession: Request<
    SessionStart & { readonly agentSessionId: string },
    AgentSessionMetadata
  >
  readonly inspectHarness: Request<
    AccountRequest & {
      readonly cwd: string
      readonly configSelections?: Readonly<Record<string, string>>
    },
    AgentSessionMetadata
  >
  readonly readHarnessFingerprint: Request<
    AccountRequest & { readonly cwd: string },
    HarnessFingerprint
  >
  readonly prompt: Request<
    SessionRequest & { readonly input: PromptInput; readonly answerKey?: string },
    PromptResult
  >
  readonly steer: Request<
    SessionRequest & { readonly input: PromptInput; readonly steerId?: string },
    boolean
  >
  readonly cancel: Request<SessionRequest & StopOptions, CancelResult>
  readonly interruptStep: Request<SessionRequest, boolean>
  readonly withdrawSteer: Request<SessionRequest & { readonly steerId: string }, boolean>
  readonly pauseForRestart: Request<SessionRequest, CancelResult>
  readonly closeAgentSession: Request<SessionRequest & StopOptions, void>
  readonly setMode: Request<SessionRequest & { readonly modeId: string }, void>
  readonly setConfigOption: Request<
    SessionRequest & { readonly configId: string; readonly value: string },
    ReadonlyArray<SessionConfigOption>
  >
  readonly setGoal: Request<SessionRequest & { readonly update: SetGoalUpdate }, SessionGoal>
  readonly clearGoal: Request<SessionRequest, void>
  readonly answerQuestion: Request<
    SessionRequest & { readonly questionId: string; readonly answer: QuestionAnswer },
    void
  >
  readonly replyToQuestion: Request<
    SessionRequest & { readonly questionId: string; readonly reply: PromptInput },
    boolean
  >
  readonly readSessionContext: Request<SessionRequest, SessionContext | undefined>
  readonly stopTask: Request<SessionRequest & { readonly taskId: string }, boolean>
  readonly readTaskOutput: Request<
    SessionRequest & { readonly taskId: string; readonly lineLimit: number },
    ReadonlyArray<string> | undefined
  >
  readonly probeHarnessAuth: Request<AccountRequest, HarnessAuthInspection>
  readonly authenticateHarness: Request<AccountRequest & { readonly methodId: string }, void>
  readonly logoutHarness: Request<AccountRequest, void>
}

export type AgentMethod = (typeof AGENT_METHODS)[number]
export type RunnerMethod = AgentMethod | TerminalMethod | ServiceMethod
export type RunnerRequests = AgentRequests & TerminalRequests & ServiceRequests
export type ParamsOf<M extends RunnerMethod> = RunnerRequests[M]["params"]
export type ResultOf<M extends RunnerMethod> = RunnerRequests[M]["result"]

export interface RunnerCallbacks extends Record<RunnerCallback, Request<unknown, unknown>> {
  readonly beforeTurn: Request<{ readonly account: number }, void>
  readonly oauthToken: Request<
    { readonly account: number; readonly rejectedAccessToken?: string },
    OAuthToken
  >
  readonly launchEnvironment: Request<{ readonly env: NodeJS.ProcessEnv }, NodeJS.ProcessEnv>
  readonly terminalEnvironment: Request<{ readonly env: NodeJS.ProcessEnv }, NodeJS.ProcessEnv>
  readonly desktopResumed: Request<object, void>
  readonly externalProcess: Request<ExternalProcessCall, void>
}

export type RunnerCallback = (typeof RUNNER_CALLBACKS)[number]

export const OAuthToken = Schema.Struct({
  accessToken: Schema.String,
  accountId: Schema.optionalKey(Schema.String),
  planType: Schema.optionalKey(Schema.String)
})
export type OAuthToken = typeof OAuthToken.Type

export const LaunchEnvironment = Schema.Record(Schema.String, Schema.String)

export const CallbackParams = {
  beforeTurn: Schema.Struct({ account: Schema.Number }),
  oauthToken: Schema.Struct({
    account: Schema.Number,
    rejectedAccessToken: Schema.optionalKey(Schema.String)
  }),
  launchEnvironment: Schema.Struct({ env: LaunchEnvironment }),
  terminalEnvironment: Schema.Struct({ env: LaunchEnvironment }),
  desktopResumed: Schema.Struct({}),
  externalProcess: ExternalProcessCall
}

const RunnerMethodName = Schema.Literals(RUNNER_METHODS)
const RunnerCallbackName = Schema.Literals(RUNNER_CALLBACKS)

export const ClientMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("request"),
    id: Schema.Number,
    method: RunnerMethodName,
    params: Schema.Unknown
  }),
  Schema.Struct({ type: Schema.Literal("abort"), id: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("ack"), journal: Schema.String, seq: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal("reply"),
    id: Schema.Number,
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.String)
  }),
  ...StreamMessages
])
export type ClientMessage = typeof ClientMessage.Type

const RuntimeErrorFields = Schema.Struct({
  operation: Schema.String,
  message: Schema.String,
  authRequired: Schema.optionalKey(Schema.Boolean),
  conversationMissing: Schema.optionalKey(Schema.Boolean),
  timedOut: Schema.optionalKey(Schema.Boolean),
  modeUnavailable: Schema.optionalKey(Schema.Boolean),
  modes: Schema.optionalKey(SessionModeState),
  thrown: Schema.optionalKey(ThrownError)
})
export type RuntimeErrorFields = typeof RuntimeErrorFields.Type

const LoadedSession = Schema.Struct({
  sessionId: Schema.String,
  harnessId: Schema.String,
  harnessAccountId: Schema.optionalKey(Schema.String),
  resumable: Schema.Boolean
})

export const RunnerMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    protocol: Schema.Number,
    journal: Schema.String,
    confirmed: Schema.Number,
    backlog: Schema.Number
  }),
  Schema.Struct({
    type: Schema.Literal("response"),
    id: Schema.Number,
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(RuntimeErrorFields)
  }),
  Schema.Struct({
    type: Schema.Literal("event"),
    journal: Schema.String,
    seq: Schema.Number,
    route: Schema.String,
    event: JournaledRuntimeEvent,
    answers: Schema.optionalKey(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literal("call"),
    id: Schema.Number,
    method: RunnerCallbackName,
    params: Schema.Unknown
  }),
  Schema.Struct({ type: Schema.Literal("step"), ref: Schema.Number, step: Schema.String }),
  Schema.Struct({ type: Schema.Literal("loaded"), sessions: Schema.Array(LoadedSession) }),
  Schema.Struct({
    type: Schema.Literal("fault"),
    origin: Schema.String,
    message: Schema.String,
    stack: Schema.optionalKey(Schema.String)
  }),
  ...TerminalMessages,
  ...ServiceMessages,
  ...StreamMessages
])
export type RunnerMessage = typeof RunnerMessage.Type

export type RunnerFault = Omit<Extract<RunnerMessage, { type: "fault" }>, "type">

export interface Request<Params, Result> {
  readonly params: Params
  readonly result: Result
}
