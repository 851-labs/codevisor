import type { EventKind } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatEventRow, ChatRows } from "./chat-rows.js"
import { projectChatEvent } from "./event-projection.js"

export interface ChatBatchEvent {
  readonly seq: number
  readonly kind: EventKind
  readonly payload: unknown
  readonly createdAt: string
}

export interface ChatBatch {
  readonly journal: string
  readonly after: number
  readonly events: ReadonlyArray<ChatBatchEvent>
}

export type ChatBatchOutcome =
  | {
      readonly kind: "applied"
      readonly through: number
      readonly itemIds: ReadonlyArray<string>
      readonly applied: ReadonlyArray<ChatBatchEvent>
    }
  | { readonly kind: "resend"; readonly after: number }

export const isOrderedBatch = (batch: ChatBatch): boolean =>
  batch.events.every((event, index) =>
    index === 0 ? event.seq > batch.after : event.seq > batch.events[index - 1]!.seq
  )

export const applyChatBatch = (rows: ChatRows, serverId: string, batch: ChatBatch) =>
  Effect.gen(function* () {
    const stored = yield* rows.receipt(batch.journal)
    if (batch.after > stored) {
      const outcome: ChatBatchOutcome = { kind: "resend", after: stored }
      return outcome
    }
    const itemIds = new Set<string>()
    const applied: Array<ChatBatchEvent> = []
    let through = stored
    for (const next of batch.events) {
      const { seq, kind, payload, createdAt } = next
      if (seq <= stored) continue
      applied.push(next)
      const revision = yield* rows.nextRevision
      const event: ChatEventRow = {
        session_id: rows.chatId,
        revision,
        global_event_id: null,
        server_id: serverId,
        kind,
        created_at: createdAt,
        payload: JSON.stringify({
          ...(typeof payload === "object" && payload !== null ? payload : { value: payload }),
          serverId
        }),
        chat_item_id: null
      }
      yield* rows.insertEvent(event)
      const itemId = yield* projectChatEvent(rows, event)
      if (itemId !== undefined) itemIds.add(itemId)
      through = seq
    }
    if (through > stored) yield* rows.setReceipt(batch.journal, through)
    const outcome: ChatBatchOutcome = { kind: "applied", through, itemIds: [...itemIds], applied }
    return outcome
  })
