import { sentByAgentOf, type PromptQueueItem } from "@codevisor/api"
import { userPromptPayload, type RecordedPrompt } from "@codevisor/chat-store"

export type { RecordedPrompt } from "@codevisor/chat-store"

import type { EventWrites } from "./chat-writes.js"
import { writeRuntimeEvent } from "./runtime-events.js"

export const writeUserPrompt = (
  writes: EventWrites,
  serverId: string,
  sessionId: string,
  prompt: RecordedPrompt
): void => {
  writeRuntimeEvent(
    writes,
    serverId,
    {
      kind: "session.output",
      subjectId: sessionId,
      payload: userPromptPayload(prompt, new Date().toISOString())
    },
    sessionId
  )
}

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
