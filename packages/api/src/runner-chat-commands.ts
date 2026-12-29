import { Schema } from "effect"

import { QuestionAnswerEntry } from "./session-updates.js"
import { AttachmentRef } from "./sessions.js"

export const ManagedRunnerSetup = Schema.Struct({
  chatKey: Schema.NonEmptyString,
  projectId: Schema.NonEmptyString,
  projectName: Schema.NonEmptyString,
  createdAt: Schema.NonEmptyString,
  repoUrl: Schema.optionalKey(Schema.NonEmptyString),
  gitToken: Schema.optionalKey(Schema.NonEmptyString),
  harnessId: Schema.optionalKey(Schema.Literals(["codex", "claude-code"])),
  accountId: Schema.NonEmptyString,
  credentialId: Schema.NonEmptyString
})
export type ManagedRunnerSetup = typeof ManagedRunnerSetup.Type

export const RunnerChatStartCommand = Schema.Struct({
  type: Schema.Literal("start"),
  commandId: Schema.String,
  harnessId: Schema.String,
  cwd: Schema.String,
  configSelections: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
})

export const RunnerChatPromptCommand = Schema.Struct({
  type: Schema.Literal("prompt"),
  promptId: Schema.String,
  assignmentId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(AttachmentRef))
})

export const RunnerChatRecovery = Schema.Struct({
  start: RunnerChatStartCommand,
  recap: Schema.String
})
export type RunnerChatRecovery = typeof RunnerChatRecovery.Type

export const RunnerChatSteerCommand = Schema.Struct({
  type: Schema.Literal("steer"),
  steerId: Schema.String,
  text: Schema.String
})

export const RunnerChatCancelCommand = Schema.Struct({
  type: Schema.Literal("cancel"),
  commandId: Schema.String
})

export const RunnerChatAnswerCommand = Schema.Struct({
  type: Schema.Literal("answer"),
  commandId: Schema.String,
  questionId: Schema.String,
  outcome: Schema.Literals(["answered", "cancelled"]),
  answers: Schema.optionalKey(Schema.Record(Schema.String, QuestionAnswerEntry))
})

export const RunnerChatModeCommand = Schema.Struct({
  type: Schema.Literal("setMode"),
  commandId: Schema.String,
  modeId: Schema.String
})

export const RunnerChatCloseCommand = Schema.Struct({
  type: Schema.Literal("close"),
  commandId: Schema.String
})

export const RunnerChatCommand = Schema.Union([
  RunnerChatStartCommand,
  RunnerChatPromptCommand,
  RunnerChatSteerCommand,
  RunnerChatCancelCommand,
  RunnerChatAnswerCommand,
  RunnerChatModeCommand,
  RunnerChatCloseCommand
])
export type RunnerChatCommand = typeof RunnerChatCommand.Type

export const runnerChatCommandId = (command: RunnerChatCommand): string => {
  switch (command.type) {
    case "prompt":
      return command.promptId
    case "steer":
      return command.steerId
    default:
      return command.commandId
  }
}

export const SealedChatCommand = Schema.Struct({
  sealedKey: Schema.optional(Schema.String),
  chatId: Schema.String,
  sealed: Schema.String
})
export type SealedChatCommand = typeof SealedChatCommand.Type
