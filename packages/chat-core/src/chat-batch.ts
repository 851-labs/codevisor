import type { EventKind } from "@codevisor/api"
import { Effect } from "effect"

import { applyRuntimeEvent, type ChatEventContext } from "./apply-event.js"

export interface ChatBatchEvent {
  readonly seq: number
  readonly kind: EventKind
  readonly payload: unknown
}

export interface ChatBatch {
  readonly journal: string
  readonly after: number
  readonly events: ReadonlyArray<ChatBatchEvent>
}

export interface BatchReceipts {
  readonly stored: (journal: string) => Effect.Effect<number>
  readonly record: (journal: string, seq: number) => Effect.Effect<void>
}

export type ChatBatchOutcome =
  | {
      readonly kind: "applied"
      readonly through: number
      readonly applied: ReadonlyArray<ChatBatchEvent>
    }
  | { readonly kind: "resend"; readonly after: number }

export const isOrderedBatch = (batch: ChatBatch): boolean =>
  batch.events.every((event, index) =>
    index === 0 ? event.seq > batch.after : event.seq > batch.events[index - 1]!.seq
  )

export const applyChatBatch = async (
  context: ChatEventContext,
  receipts: BatchReceipts,
  batch: ChatBatch
): Promise<ChatBatchOutcome> => {
  const stored = await Effect.runPromise(receipts.stored(batch.journal))
  if (batch.after > stored) return { kind: "resend", after: stored }
  const applied: Array<ChatBatchEvent> = []
  for (const next of batch.events) {
    if (next.seq <= stored) continue
    await applyRuntimeEvent(
      context,
      { kind: next.kind, subjectId: context.sessionId, payload: next.payload },
      receipts.record(batch.journal, next.seq)
    )
    applied.push(next)
  }
  return { kind: "applied", through: applied.at(-1)?.seq ?? stored, applied }
}
