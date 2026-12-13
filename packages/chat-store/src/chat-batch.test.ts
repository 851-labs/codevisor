import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { applyChatBatch, isOrderedBatch, type ChatBatchEvent } from "./chat-batch.js"
import { conformanceScript } from "./conformance.js"
import { emptyMemoryChat, memoryChatRows } from "./memory-chat-rows.js"

const events = (seqs: ReadonlyArray<number>): ReadonlyArray<ChatBatchEvent> =>
  seqs.map((seq, index) => ({
    seq,
    ...conformanceScript[index % conformanceScript.length]!,
    createdAt: "2026-01-01T00:00:00.000Z"
  }))

describe("applying a batch of a chat's events", () => {
  it("applies new events once, skips ones already stored, and records how far it got", () => {
    const chat = emptyMemoryChat()
    const rows = memoryChatRows(chat)
    const first = Effect.runSync(
      applyChatBatch(rows, "sandbox", { journal: "j", after: 0, events: events([3, 7]) })
    )
    const replay = Effect.runSync(
      applyChatBatch(rows, "sandbox", { journal: "j", after: 0, events: events([3, 7, 9]) })
    )

    expect(first).toMatchObject({ kind: "applied", through: 7 })
    expect(replay).toMatchObject({ kind: "applied", through: 9 })
    expect(chat.events.map((event) => event.revision)).toEqual([1, 2, 3])
    expect(chat.receipts.get("j")).toBe(9)
    expect(JSON.parse(chat.events[0]!.payload)).toMatchObject({ serverId: "sandbox" })
  })

  it("asks for a resend when the batch starts after events it never got", () => {
    const chat = emptyMemoryChat()
    const rows = memoryChatRows(chat)
    Effect.runSync(applyChatBatch(rows, "sandbox", { journal: "j", after: 0, events: events([2]) }))

    expect(
      Effect.runSync(
        applyChatBatch(rows, "sandbox", { journal: "j", after: 5, events: events([8]) })
      )
    ).toEqual({ kind: "resend", after: 2 })
    expect(chat.events).toHaveLength(1)
    expect(
      Effect.runSync(applyChatBatch(rows, "sandbox", { journal: "k", after: 0, events: [] }))
    ).toEqual({ kind: "applied", through: 0, itemIds: [], applied: [] })
  })

  it("accepts only batches whose sequence numbers rise after the previous event", () => {
    expect(isOrderedBatch({ journal: "j", after: 2, events: events([3, 5]) })).toBe(true)
    expect(isOrderedBatch({ journal: "j", after: 3, events: events([3]) })).toBe(false)
    expect(isOrderedBatch({ journal: "j", after: 0, events: events([4, 4]) })).toBe(false)
  })
})
