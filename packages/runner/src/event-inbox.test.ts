import { expect, it } from "vitest"

import { makeEventInbox } from "./event-inbox.js"
import { memoryReceipts } from "./test-support.js"

const busyFor = (ms: number): void => {
  const until = performance.now() + ms
  while (performance.now() < until) continue
}

it("lets other work run while it applies a long backlog", async () => {
  const inbox = makeEventInbox(() => undefined)
  let applied = 0
  inbox.deliverTo({
    sinkFor: () => () => {
      busyFor(1)
      applied += 1
    },
    receipts: memoryReceipts()
  })
  const connection = inbox.open(
    { journal: "journal-1", confirmed: 0, backlog: 100 },
    () => undefined
  )
  let appliedWhenOtherWorkRan: number | undefined
  setTimeout(() => {
    appliedWhenOtherWorkRan = applied
  }, 0)

  for (let seq = 1; seq <= 100; seq++) {
    connection.receive({
      seq,
      route: "chat-1",
      event: { kind: "session.output", subjectId: "agent-1", payload: { seq } }
    })
  }
  await connection.caughtUp

  expect(applied).toBe(100)
  expect(appliedWhenOtherWorkRan).toBeLessThan(20)
})

const seqOf = (payload: unknown): number =>
  typeof payload === "object" &&
  payload !== null &&
  "seq" in payload &&
  typeof payload.seq === "number"
    ? payload.seq
    : 0

it("keeps an event the server failed to save and saves it before anything after it", async () => {
  const inbox = makeEventInbox(() => undefined)
  const saved: Array<number> = []
  let failuresLeft = 1
  const receipts = memoryReceipts()
  inbox.deliverTo({
    sinkFor: () => (event, saveReceipt) => {
      const seq = seqOf(event.payload)
      if (seq === 2 && failuresLeft > 0) {
        failuresLeft -= 1
        throw new Error("database is locked")
      }
      saved.push(seq)
      saveReceipt()
    },
    receipts
  })
  const acks: Array<number> = []
  const connection = inbox.open({ journal: "journal-1", confirmed: 0, backlog: 3 }, (seq) => {
    acks.push(seq)
  })

  for (let seq = 1; seq <= 3; seq++) {
    connection.receive({
      seq,
      route: "chat-1",
      event: { kind: "session.output", subjectId: "agent-1", payload: { seq } }
    })
  }
  await connection.caughtUp

  expect(saved).toEqual([1, 2, 3])
  expect(acks.at(-1)).toBe(3)
  expect(receipts.stored.get("journal-1")?.get("chat-1")).toBe(3)
})
