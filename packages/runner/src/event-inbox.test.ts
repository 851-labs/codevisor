import { expect, it, vi } from "vitest"

import { makeEventInbox, type SkippedEvent } from "./event-inbox.js"
import type { JournaledEvent } from "./journal-records.js"
import { openLateEventFiles } from "./late-event-files.js"
import { memoryReceipts, temporaryDirectory } from "./test-support.js"

const testInbox = () =>
  makeEventInbox({
    log: () => undefined,
    lateEvents: openLateEventFiles(temporaryDirectory("runner-late-"))
  })

const busyFor = (ms: number): void => {
  const until = performance.now() + ms
  while (performance.now() < until) continue
}

it("lets other work run while it applies a long backlog", async () => {
  const inbox = testInbox()
  let applied = 0
  inbox.deliverTo({
    sinkFor: () => () => {
      busyFor(1)
      applied += 1
    },
    exists: () => Promise.resolve(true),
    onSkipped: () => undefined,
    onLate: () => undefined,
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
  const inbox = testInbox()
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
    exists: () => Promise.resolve(true),
    onSkipped: () => undefined,
    onLate: () => undefined,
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

const eventOf = (route: string, seq: number): JournaledEvent => ({
  seq,
  route,
  event: { kind: "session.output", subjectId: "agent-1", payload: { seq } }
})

const inboxWithout = (missing: Set<string>, journal: string, known: ReadonlyArray<string>) => {
  const inbox = testInbox()
  const saved: Array<readonly [string, number]> = []
  const skipped: Array<SkippedEvent> = []
  const acks: Array<number> = []
  const receipts = memoryReceipts()
  for (const route of known) receipts.record(journal, route, 1)
  const failedFor = new Map<string, number>()
  inbox.deliverTo({
    sinkFor: (route) => (event, saveReceipt) => {
      if (missing.has(route)) {
        failedFor.set(route, (failedFor.get(route) ?? 0) + 1)
        throw new Error(`Session not found: ${route}`)
      }
      saved.push([route, seqOf(event.payload)])
      saveReceipt()
    },
    exists: async (route) => !missing.has(route),
    onSkipped: (event) => skipped.push(event),
    onLate: () => undefined,
    receipts
  })
  return { inbox, saved, skipped, acks, failedFor }
}

it("skips what a deleted chat still sends, so that the other chats get their events", async () => {
  const { inbox, saved, skipped, acks } = inboxWithout(new Set(["deleted"]), "journal-1", [
    "deleted"
  ])
  const connection = inbox.open({ journal: "journal-1", confirmed: 1, backlog: 1 }, (seq) =>
    acks.push(seq)
  )

  connection.receive(eventOf("deleted", 2))
  connection.receive(eventOf("other", 3))
  await vi.waitFor(() => expect(acks.at(-1)).toBe(3))

  expect(saved).toEqual([["other", 3]])
  expect(skipped).toEqual([{ route: "deleted", waitedBefore: 0 }])
})

it("keeps trying for a chat that is still being made", async () => {
  const missing = new Set(["new"])
  const { inbox, saved, skipped, acks, failedFor } = inboxWithout(missing, "journal-1", [])
  const connection = inbox.open({ journal: "journal-1", confirmed: 0, backlog: 0 }, (seq) =>
    acks.push(seq)
  )

  connection.receive(eventOf("new", 1))
  await vi.waitFor(() => expect(failedFor.get("new")).toBeGreaterThan(1))
  missing.delete("new")
  await vi.waitFor(() => expect(acks).toEqual([1]))

  expect(saved).toEqual([["new", 1]])
  expect(skipped).toEqual([])
})
