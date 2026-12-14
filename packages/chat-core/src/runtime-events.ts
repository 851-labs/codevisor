import type { RuntimeEvent } from "@codevisor/agent-runtime/events"
import type { AttachmentRef } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatWrites } from "./chat-writes.js"
import { echoesHiddenPrompt } from "./hidden-prompt-titles.js"

export const writeRuntimeEvent = (writes: ChatWrites, serverId: string, event: RuntimeEvent) =>
  Effect.gen(function* () {
    const payload = objectPayload(event.payload)
    const harnessTitle =
      event.kind === "session.updated" &&
      payload.sessionUpdate === "session_info_update" &&
      typeof payload.title === "string"
        ? payload.title.trim()
        : undefined
    if (harnessTitle !== undefined && harnessTitle.length > 0) {
      if (yield* echoesHiddenPrompt(writes, harnessTitle)) return
      const updated = yield* writes.titleFromHarness(harnessTitle)
      if (updated !== undefined) yield* writes.append("session.updated", updated)
      return
    }
    yield* writes.append(event.kind, { ...payload, serverId })
  })

const conversationRoles = new Set(["user", "assistant", "system"])

const isConversationPayload = (
  payload: unknown
): payload is {
  readonly role: "user" | "assistant" | "system"
  readonly text: string
  readonly messageId?: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
} =>
  typeof payload === "object" &&
  payload !== null &&
  "role" in payload &&
  "text" in payload &&
  conversationRoles.has(String(payload.role)) &&
  typeof payload.text === "string" &&
  (!("messageId" in payload) || typeof payload.messageId === "string") &&
  (!("attachments" in payload) || Array.isArray(payload.attachments))

const conversationPayload = (
  payload: unknown
):
  | {
      readonly role: "user" | "assistant" | "system"
      readonly text: string
      readonly messageId?: string
      readonly attachments?: ReadonlyArray<AttachmentRef>
    }
  | undefined => {
  if (isConversationPayload(payload)) {
    return payload
  }
  if (!isRecord(payload) || typeof payload.sessionUpdate !== "string") {
    return undefined
  }
  if (typeof payload.parentToolCallId === "string") {
    return undefined
  }
  const text = textFromRawContent(payload.content)
  if (text === undefined) {
    return undefined
  }
  switch (payload.sessionUpdate) {
    case "user_message_chunk":
      return {
        role: "user",
        text,
        ...(typeof payload.messageId === "string" ? { messageId: payload.messageId } : {})
      }
    case "agent_message_chunk":
      return {
        role: "assistant",
        text,
        ...(typeof payload.messageId === "string" ? { messageId: payload.messageId } : {})
      }
    default:
      return undefined
  }
}

export const isEchoedUserPrompt = (event: RuntimeEvent): boolean =>
  conversationPayload(event.payload)?.role === "user" &&
  objectPayload(event.payload).origin !== "event"

const textFromRawContent = (content: unknown): string | undefined =>
  isRecord(content) && content.type === "text" && typeof content.text === "string"
    ? content.text
    : undefined

export const objectPayload = (payload: unknown): Record<string, unknown> =>
  isRecord(payload) ? payload : { value: payload }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
