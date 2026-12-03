import {
  sentByAgentFields,
  sentByAgentOf,
  type AgentRef,
  type AttachmentRef,
  type PromptAttribution,
  type PromptOrigin,
  type PromptQueueItem
} from "@codevisor/api"

import { writeEventsTogether, type EventWrites } from "../event-writes.js"
import type { CodevisorServerServices, EventFanout } from "../server-context.js"
import { transcriptOrigin } from "./prompt-origin.js"
import { writeRuntimeEvent } from "./session-events.js"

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

export const recordUserPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  prompt: RecordedPrompt
): Promise<void> =>
  writeEventsTogether(services.db, fanout, (writes) =>
    writeUserPrompt(writes, serverId, sessionId, prompt)
  )

export const writeUserPrompt = (
  writes: EventWrites,
  serverId: string,
  sessionId: string,
  prompt: RecordedPrompt
): void => {
  const { messageId, text, startsTurn } = prompt
  const refs = prompt.attachments ?? []
  writeRuntimeEvent(
    writes,
    serverId,
    {
      kind: "session.output",
      subjectId: sessionId,
      payload: {
        role: "user",
        messageId,
        sentAt: prompt.sentAt ?? new Date().toISOString(),
        ...(startsTurn ? { startsTurn: true } : {}),
        text,
        ...(refs.length === 0 ? {} : { attachments: refs }),
        ...transcriptOrigin(prompt.origin),
        ...(prompt.attribution === undefined ? {} : { attribution: prompt.attribution }),
        ...sentByAgentFields(prompt.sentByAgent)
      }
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
