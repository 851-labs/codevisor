import { Schema } from "effect"

import { BotConversationPage } from "./bots.js"
import { CreateProjectRequest } from "./projects.js"
import {
  CreateSessionRequest,
  SessionSummary,
  TranscriptPage,
  UpdateSessionRequest
} from "./sessions.js"

export const OpenSessionRequest = Schema.Struct({
  project: Schema.optional(CreateProjectRequest),
  session: CreateSessionRequest,
  update: Schema.optional(UpdateSessionRequest),
  transcriptLimit: Schema.optional(Schema.Number)
})
export type OpenSessionRequest = typeof OpenSessionRequest.Type

export const OpenSessionResponse = Schema.Struct({
  session: SessionSummary,
  transcript: TranscriptPage,
  runtime: Schema.Unknown,
  conversation: Schema.optional(BotConversationPage)
})
export type OpenSessionResponse = typeof OpenSessionResponse.Type
