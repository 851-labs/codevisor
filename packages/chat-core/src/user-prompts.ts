import { sentByAgentOf, type PromptQueueItem } from "@codevisor/api"
import { userPromptPayload, type RecordedPrompt } from "@codevisor/chat-store"

export type { RecordedPrompt } from "@codevisor/chat-store"

import type { ChatWrites } from "./chat-writes.js"
import { writeRuntimeEvent } from "./runtime-events.js"

export const writeUserPrompt = (writes: ChatWrites, serverId: string, prompt: RecordedPrompt) =>
  writeRuntimeEvent(writes, serverId, {
    kind: "session.output",
    subjectId: "",
    payload: userPromptPayload(prompt, new Date().toISOString())
  })

export const queuedPrompt = (item: PromptQueueItem): RecordedPrompt => ({
  messageId: item.id,
  text: item.text,
  attachments: item.attachments,
  origin: item.origin,
  attribution: item.attribution,
  sentByAgent: sentByAgentOf(item),
  sentAt: item.createdAt,
  startsTurn: false
})
