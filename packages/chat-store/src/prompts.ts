import {
  sentByAgentFields,
  type AgentRef,
  type AttachmentRef,
  type PromptAttribution,
  type PromptOrigin
} from "@codevisor/api"

import type { JsonRecord } from "./event-payloads.js"

export interface RecordedPrompt {
  readonly messageId: string
  readonly text: string
  readonly attachments: ReadonlyArray<AttachmentRef> | undefined
  readonly origin: PromptOrigin | undefined
  readonly attribution?: PromptAttribution | undefined
  readonly sentByAgent?: AgentRef | undefined
  readonly sentAt?: string
  readonly startsTurn: boolean
}

export const transcriptOrigin = (
  origin: PromptOrigin | undefined
): { readonly origin?: "event" } => (origin === "system" ? { origin: "event" } : {})

export const userPromptPayload = (prompt: RecordedPrompt, now: string): JsonRecord => {
  const refs = prompt.attachments ?? []
  return {
    role: "user",
    messageId: prompt.messageId,
    sentAt: prompt.sentAt ?? now,
    ...(prompt.startsTurn ? { startsTurn: true } : {}),
    text: prompt.text,
    ...(refs.length === 0 ? {} : { attachments: refs }),
    ...transcriptOrigin(prompt.origin),
    ...(prompt.attribution === undefined ? {} : { attribution: prompt.attribution }),
    ...sentByAgentFields(prompt.sentByAgent)
  }
}

export const endsTurn = (kind: string, payload: JsonRecord): boolean =>
  kind === "session.error" ||
  (kind === "session.updated" &&
    (payload.turnState === "ended" || typeof payload.stopReason === "string"))

export const startsTurn = (kind: string, payload: JsonRecord): boolean =>
  kind === "session.updated" && payload.turnState === "started"
