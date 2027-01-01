import { Schema } from "effect"

import { PluginCapabilities } from "./plugins.js"

export const DiffStat = Schema.Struct({
  path: Schema.String,
  added: Schema.Number,
  removed: Schema.Number
})
export type DiffStat = typeof DiffStat.Type

export const ToolCallStatus = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "failed",
  "cancelled"
])
export type ToolCallStatus = typeof ToolCallStatus.Type

export const TurnInitiator = Schema.Literals(["user", "agent"])
export type TurnInitiator = typeof TurnInitiator.Type

export const TurnStopKind = Schema.Literals([
  "usageLimit",
  "authRequired",
  "forbidden",
  "harnessFailed",
  "refused",
  "notInstalled",
  "interrupted",
  "pausedForUpdate"
])
export type TurnStopKind = typeof TurnStopKind.Type

export const TurnLifecycle = Schema.Struct({
  turnId: Schema.String,
  turnState: Schema.Literals(["started", "ended"]),
  initiatedBy: TurnInitiator,
  stopReason: Schema.optional(Schema.String),
  stopDetail: Schema.optional(Schema.String),
  stopKind: Schema.optional(TurnStopKind),
  resetsAt: Schema.optional(Schema.String),
  retryable: Schema.optional(Schema.Boolean)
})
export type TurnLifecycle = typeof TurnLifecycle.Type

export const ToolCallPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["tool_call", "tool_call_update"]),
  toolCallId: Schema.String,
  title: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  status: Schema.optional(ToolCallStatus),
  diffStats: Schema.optional(Schema.Array(DiffStat)),
  parentToolCallId: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Unknown),
  locations: Schema.optional(Schema.Unknown),
  rawInput: Schema.optional(Schema.Unknown),
  rawOutput: Schema.optional(Schema.Unknown),
  exitCode: Schema.optional(Schema.Number),
  _meta: Schema.optional(Schema.Unknown)
})
export type ToolCallPayload = typeof ToolCallPayload.Type

export const MessagePhase = Schema.Literals(["commentary", "final"])
export type MessagePhase = typeof MessagePhase.Type

export const AgentChunkPayload = Schema.Struct({
  sessionUpdate: Schema.Literals([
    "agent_message_chunk",
    "agent_thought_chunk",
    "user_message_chunk"
  ]),
  content: Schema.Unknown,
  messageId: Schema.optional(Schema.String),
  parentToolCallId: Schema.optional(Schema.String),
  phase: Schema.optional(MessagePhase)
})
export type AgentChunkPayload = typeof AgentChunkPayload.Type

export const ContextCompactionStatus = Schema.Literals(["started", "completed", "failed"])
export type ContextCompactionStatus = typeof ContextCompactionStatus.Type

export const ContextCompactionPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["context_compaction"]),
  compactionId: Schema.optional(Schema.String),
  status: ContextCompactionStatus
})
export type ContextCompactionPayload = typeof ContextCompactionPayload.Type

export const BackgroundTask = Schema.Struct({
  id: Schema.String,
  description: Schema.String,
  status: Schema.String,
  taskType: Schema.String,
  toolUseId: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  command: Schema.optional(Schema.String),
  hasOutput: Schema.optional(Schema.Boolean),
  canStop: Schema.optional(Schema.Boolean)
})
export type BackgroundTask = typeof BackgroundTask.Type

export const BackgroundTaskOutput = Schema.Struct({
  lines: Schema.Array(Schema.String)
})
export type BackgroundTaskOutput = typeof BackgroundTaskOutput.Type

export const BackgroundTasksPayload = Schema.Struct({
  backgroundTasks: Schema.Array(BackgroundTask)
})
export type BackgroundTasksPayload = typeof BackgroundTasksPayload.Type

export const SessionPlanEntry = Schema.Struct({
  content: Schema.String,
  priority: Schema.Literals(["high", "medium", "low"]),
  status: Schema.Literals(["pending", "in_progress", "completed"])
})
export type SessionPlanEntry = typeof SessionPlanEntry.Type

export const SessionPlan = Schema.Struct({
  entries: Schema.Array(SessionPlanEntry)
})
export type SessionPlan = typeof SessionPlan.Type

export const PlanDocumentPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["plan_document"]),
  markdown: Schema.String
})
export type PlanDocumentPayload = typeof PlanDocumentPayload.Type

export const QuestionOption = Schema.Struct({
  id: Schema.optional(Schema.String),
  label: Schema.String,
  description: Schema.optional(Schema.String)
})
export type QuestionOption = typeof QuestionOption.Type

export const AUTOMATION_QUESTION_PREFIX = "browser-setup:"

export const QuestionPresentation = Schema.Literals([
  "browserExtensionSetup",
  "browserExtensionWaiting",
  "browserExtensionUpdate",
  "computerUsePermissions",
  "pluginSetup",
  "iosInstall"
])
export type QuestionPresentation = typeof QuestionPresentation.Type

export const PluginSetupRequest = Schema.Struct({
  plugin: Schema.String,
  catalogId: Schema.optional(Schema.String),
  serverId: Schema.optional(Schema.String),
  name: Schema.String,
  publisher: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  reason: Schema.String,
  auth: Schema.Literals(["none", "fields", "oauth2", "mcpOAuth"]),
  capabilities: PluginCapabilities,
  machine: Schema.Struct({ id: Schema.String, name: Schema.String })
})
export type PluginSetupRequest = typeof PluginSetupRequest.Type

export const QuestionSpec = Schema.Struct({
  id: Schema.String,
  header: Schema.optional(Schema.String),
  question: Schema.String,
  options: Schema.Array(QuestionOption),
  multiSelect: Schema.optional(Schema.Boolean),
  allowsOther: Schema.Boolean,
  isSecret: Schema.optional(Schema.Boolean),
  isApproval: Schema.optional(Schema.Boolean),
  backOptionLabel: Schema.optional(Schema.String),
  presentation: Schema.optional(QuestionPresentation),
  pluginSetup: Schema.optional(PluginSetupRequest)
})
export type QuestionSpec = typeof QuestionSpec.Type

export const QuestionPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["question"]),
  questionId: Schema.String,
  message: Schema.optional(Schema.String),
  questions: Schema.Array(QuestionSpec),
  autoResolutionMs: Schema.optional(Schema.Number)
})
export type QuestionPayload = typeof QuestionPayload.Type

export const QuestionOutcome = Schema.Literals(["answered", "cancelled", "autoResolved", "replied"])
export type QuestionOutcome = typeof QuestionOutcome.Type

export const QuestionAnswerEntry = Schema.Struct({
  answers: Schema.Array(Schema.String),
  note: Schema.optional(Schema.String)
})
export type QuestionAnswerEntry = typeof QuestionAnswerEntry.Type

export const QuestionResolvedPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["question_resolved"]),
  questionId: Schema.String,
  outcome: QuestionOutcome,
  questions: Schema.Array(QuestionSpec),
  answers: Schema.optional(Schema.Record(Schema.String, QuestionAnswerEntry))
})
export type QuestionResolvedPayload = typeof QuestionResolvedPayload.Type

export const PluginSetupState = Schema.Literals(["pending", "connected"])
export type PluginSetupState = typeof PluginSetupState.Type

export const PluginSetupPayload = Schema.Struct({
  sessionUpdate: Schema.Literals(["plugin_setup"]),
  setupId: Schema.String,
  state: PluginSetupState,
  request: PluginSetupRequest
})
export type PluginSetupPayload = typeof PluginSetupPayload.Type

export const TranscriptSetupRequest = Schema.Struct({
  questionId: Schema.String,
  presentation: QuestionPresentation,
  outcome: Schema.optional(QuestionOutcome)
})
export type TranscriptSetupRequest = typeof TranscriptSetupRequest.Type

export const TranscriptIOSBuild = Schema.Struct({
  buildId: Schema.String,
  title: Schema.String,
  version: Schema.String,
  marketingVersion: Schema.optional(Schema.String),
  iconPNGBase64: Schema.optional(Schema.String),
  expiresAt: Schema.Number,
  sessionId: Schema.optional(Schema.String),
  machineId: Schema.optional(Schema.String)
})
export type TranscriptIOSBuild = typeof TranscriptIOSBuild.Type

export const TranscriptPluginSetup = Schema.Struct({
  id: Schema.String,
  state: PluginSetupState,
  request: PluginSetupRequest
})
export type TranscriptPluginSetup = typeof TranscriptPluginSetup.Type
