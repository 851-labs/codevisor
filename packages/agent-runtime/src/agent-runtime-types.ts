import type {
  Harness,
  HarnessUsageLimits,
  SessionConfigOption,
  SessionContext,
  SessionGoal
} from "@codevisor/api"
import { Effect } from "effect"

import type { AgentSessionListOptions, AgentSessionSummary } from "./agent-sessions.js"
import type { StopOptions } from "./agent-stopping.js"
import type { HarnessFingerprint } from "./harness-fingerprint.js"
import { AgentRuntimeError } from "./types.js"
import type {
  AgentProvider,
  AgentSessionMetadata,
  CancelResult,
  HarnessDefinition,
  HarnessAccountContext,
  HarnessAuthInspection,
  PromptInput,
  PromptResult,
  ProviderEnvironment,
  ProviderId,
  QuestionAnswer,
  RuntimeEventSink,
  SetGoalUpdate
} from "./types.js"

export type ProviderFactory = (environment: ProviderEnvironment) => AgentProvider

export interface AgentRuntimeConfig {
  readonly env?: NodeJS.ProcessEnv
  readonly executableExists?: (name: string, env: NodeJS.ProcessEnv) => boolean
  readonly locateExecutable?: (name: string, env: NodeJS.ProcessEnv) => string | undefined
  readonly providerFactories?: ReadonlyArray<ProviderFactory>
  readonly providers?: Partial<Record<ProviderId, AgentProvider>>
  readonly resolveEnv?: () => Promise<NodeJS.ProcessEnv>
  readonly resolveDirectoryEnv?: (directory: string) => Promise<NodeJS.ProcessEnv>
  readonly launchEnvironment?: (
    env: NodeJS.ProcessEnv
  ) => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  readonly readVersionOutput?: (path: string, env: NodeJS.ProcessEnv) => Promise<string>
}

export interface LoadedAgentSessionInfo {
  readonly sessionId: string
  readonly harnessId: string
  readonly harnessAccountId?: string
  readonly resumable: boolean
}

export interface AgentRuntimeService {
  readonly catalog: ReadonlyArray<HarnessDefinition>
  readonly discoverHarnesses: Effect.Effect<ReadonlyArray<Harness>, AgentRuntimeError>
  readonly refreshEnvironment: Effect.Effect<void, AgentRuntimeError>
  readonly refreshHarnessVersions: (
    harnessIds: ReadonlyArray<string>
  ) => Effect.Effect<void, AgentRuntimeError>
  readonly listAgentSessions: (
    harnessId: string,
    account?: HarnessAccountContext,
    options?: AgentSessionListOptions
  ) => Effect.Effect<ReadonlyArray<AgentSessionSummary>, AgentRuntimeError>
  readonly placeConfigValue: (
    harnessId: string,
    option: SessionConfigOption,
    value: string
  ) => Effect.Effect<string | undefined, AgentRuntimeError>
  readonly readHarnessUsageLimits: (
    harnessId: string,
    cwd: string,
    account?: HarnessAccountContext
  ) => Effect.Effect<HarnessUsageLimits, AgentRuntimeError>
  readonly createAgentSession: (
    harnessId: string,
    cwd: string,
    sink: RuntimeEventSink,
    account?: HarnessAccountContext,
    toolGateway?: import("./types.js").ToolGatewayConfig,
    sessionOptions?: import("./types.js").CreateSessionOptions
  ) => Effect.Effect<string, AgentRuntimeError>
  readonly inspectHarness: (
    harnessId: string,
    cwd: string,
    account?: HarnessAccountContext,
    configSelections?: Readonly<Record<string, string>>
  ) => Effect.Effect<AgentSessionMetadata, AgentRuntimeError>
  readonly readHarnessFingerprint: (
    harnessId: string,
    cwd: string,
    account?: HarnessAccountContext
  ) => Effect.Effect<HarnessFingerprint, AgentRuntimeError>
  readonly loadAgentSession: (
    harnessId: string,
    agentSessionId: string,
    cwd: string,
    sink: RuntimeEventSink,
    account?: HarnessAccountContext,
    toolGateway?: import("./types.js").ToolGatewayConfig,
    sessionOptions?: import("./types.js").CreateSessionOptions
  ) => Effect.Effect<AgentSessionMetadata, AgentRuntimeError>
  readonly prompt: (
    sessionId: string,
    input: string | PromptInput
  ) => Effect.Effect<PromptResult, AgentRuntimeError>
  readonly steer?: (
    sessionId: string,
    input: string | PromptInput,
    steerId?: string
  ) => Effect.Effect<boolean, AgentRuntimeError>
  readonly cancel: (
    sessionId: string,
    options?: StopOptions
  ) => Effect.Effect<CancelResult, AgentRuntimeError>
  readonly interruptStep?: (sessionId: string) => Effect.Effect<boolean, AgentRuntimeError>
  readonly withdrawSteer?: (
    sessionId: string,
    steerId: string
  ) => Effect.Effect<boolean, AgentRuntimeError>
  readonly pauseForRestart?: (sessionId: string) => Effect.Effect<CancelResult, AgentRuntimeError>
  readonly loadedAgentMetadata?: (sessionId: string) => AgentSessionMetadata | undefined
  readonly loadedAgentSessionIds: () => ReadonlyArray<string>
  readonly loadedAgentSessions: () => ReadonlyArray<LoadedAgentSessionInfo>
  readonly closeAgentSession: (
    sessionId: string,
    options?: StopOptions
  ) => Effect.Effect<void, AgentRuntimeError>
  readonly setMode: (sessionId: string, modeId: string) => Effect.Effect<void, AgentRuntimeError>
  readonly setConfigOption: (
    sessionId: string,
    configId: string,
    value: string
  ) => Effect.Effect<ReadonlyArray<SessionConfigOption>, AgentRuntimeError>
  readonly setGoal: (
    sessionId: string,
    update: SetGoalUpdate
  ) => Effect.Effect<SessionGoal, AgentRuntimeError>
  readonly clearGoal: (sessionId: string) => Effect.Effect<void, AgentRuntimeError>
  readonly answerQuestion: (
    sessionId: string,
    questionId: string,
    answer: QuestionAnswer
  ) => Effect.Effect<void, AgentRuntimeError>
  readonly replyToQuestion: (
    sessionId: string,
    questionId: string,
    reply: PromptInput
  ) => Effect.Effect<boolean, AgentRuntimeError>
  readonly readSessionContext: (
    sessionId: string
  ) => Effect.Effect<SessionContext | undefined, AgentRuntimeError>
  readonly stopTask: (
    sessionId: string,
    taskId: string
  ) => Effect.Effect<boolean, AgentRuntimeError>
  readonly readTaskOutput: (
    sessionId: string,
    taskId: string,
    lineLimit: number
  ) => Effect.Effect<ReadonlyArray<string> | undefined, AgentRuntimeError>
  readonly probeHarnessAuth: (
    harnessId: string,
    account?: HarnessAccountContext
  ) => Effect.Effect<HarnessAuthInspection, AgentRuntimeError>
  readonly authenticateHarness: (
    harnessId: string,
    methodId: string,
    account?: HarnessAccountContext
  ) => Effect.Effect<void, AgentRuntimeError>
  readonly logoutHarness: (
    harnessId: string,
    account?: HarnessAccountContext
  ) => Effect.Effect<void, AgentRuntimeError>
}
