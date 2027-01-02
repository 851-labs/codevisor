import { readdirSync } from "node:fs"

import { expect, it, vi } from "vitest"

import { makeEventInbox, type LateNotice } from "./event-inbox.js"
import type { JournaledEvent } from "./journal-records.js"
import { openLateEventFiles } from "./late-event-files.js"
import { memoryReceipts, temporaryDirectory } from "./test-support.js"

const JOURNAL = "journal-1"

const eventOf = (route: string, seq: number): JournaledEvent => ({
  seq,
  route,
  event: { kind: "session.output", subjectId: "agent-1", payload: { text: `event ${seq}` } }
})

const makeServer = () => {
  const broken = new Set<string>()
  const deleted = new Set<string>()
  const saved: Array<string> = []
  const notices: Array<LateNotice["kind"]> = []
  return { broken, deleted, saved, notices, receipts: memoryReceipts() }
}

const startInbox = (
  { broken, deleted, saved, notices, receipts }: ReturnType<typeof makeServer>,
  folder: string,
  limitBytes?: number
) => {
  const inbox = makeEventInbox({
    log: () => undefined,
    lateEvents: openLateEventFiles(folder, limitBytes),
    lateRetryDelayMs: () => 5
  })
  inbox.deliverTo({
    sinkFor:
      (route) =>
      ({ payload }, saveReceipt) => {
        const text = JSON.stringify(payload)
        const isBroken = [...broken].some((words) => text.includes(words))
        if (isBroken || deleted.has(route)) throw new Error("Can't be saved")
        saved.push(`${route}: ${text.slice(9, -2)}`)
        saveReceipt()
      },
    exists: async (route) => !deleted.has(route),
    onSkipped: () => undefined,
    onLate: ({ kind }) => notices.push(kind),
    receipts
  })
  return inbox
}

const receiveAll = (
  inbox: ReturnType<typeof startInbox>,
  records: ReadonlyArray<JournaledEvent>
) => {
  const acks: Array<number> = []
  const connection = inbox.open(
    { journal: JOURNAL, confirmed: 0, backlog: records.length },
    (seq) => acks.push(seq)
  )
  for (const record of records) connection.receive(record)
  return { ...connection, acks }
}

const FIVE = [eventOf("a", 1), eventOf("a", 2), eventOf("a", 3), eventOf("b", 4), eventOf("a", 5)]

it("lets the other chats go on while one waits, and then saves that one in order", async () => {
  const server = makeServer()
  const folder = temporaryDirectory("late-events-")
  server.broken.add("event 2")
  const { caughtUp, acks } = receiveAll(startInbox(server, folder), FIVE)

  await caughtUp
  expect(acks.at(-1)).toBe(5)
  expect(server.saved).toEqual(["a: event 1", "b: event 4"])

  server.broken.clear()
  await vi.waitFor(() => expect(server.notices).toEqual(["putAside", "saved"]))
  expect(server.saved.slice(2)).toEqual(["a: event 2", "a: event 3", "a: event 5"])
  expect(readdirSync(folder)).toEqual([])
})

it("goes on with what waits after a restart, without holding up the start", async () => {
  const server = makeServer()
  const folder = temporaryDirectory("late-events-")
  server.broken.add("event 2")
  await receiveAll(startInbox(server, folder), FIVE).caughtUp

  const next = makeServer()
  next.broken.add("event 2")
  next.receipts.record(JOURNAL, "a", 1)
  next.receipts.record(JOURNAL, "b", 4)
  const restarted = startInbox(next, folder)
  const { receive, caughtUp } = restarted.open(
    { journal: JOURNAL, confirmed: 5, backlog: 5 },
    () => undefined
  )
  await caughtUp
  receive(eventOf("a", 6))
  next.broken.clear()

  await vi.waitFor(() => expect(next.notices).toEqual(["saved"]))
  expect(next.saved).toEqual(["a: event 2", "a: event 3", "a: event 5", "a: event 6"])
})

it("forgets what waits when its chat is deleted", async () => {
  const server = makeServer()
  const folder = temporaryDirectory("late-events-")
  server.broken.add("event 2")
  await receiveAll(startInbox(server, folder), FIVE).caughtUp
  expect(readdirSync(folder)).toHaveLength(1)

  server.deleted.add("a")

  await vi.waitFor(() => expect(readdirSync(folder)).toEqual([]))
  expect(server.saved).toEqual(["a: event 1", "b: event 4"])
})

it("drops what one chat sends beyond its limit, and nothing of the others", async () => {
  const server = makeServer()
  const folder = temporaryDirectory("late-events-")
  server.broken.add("event 1")
  const records = Array.from({ length: 41 }, (_, index) =>
    eventOf(index === 40 ? "b" : "a", index + 1)
  )
  const { caughtUp, acks } = receiveAll(startInbox(server, folder, 1_000), records)

  await caughtUp
  expect(acks.at(-1)).toBe(41)
  expect(server.saved).toEqual(["b: event 41"])
  expect(server.notices).toEqual(["putAside", "full"])

  server.broken.clear()
  await vi.waitFor(() => expect(server.notices.at(-1)).toBe("saved"))
  const ofChat = server.saved.slice(1)
  expect(ofChat.length).toBeGreaterThan(1)
  expect(ofChat).toEqual(ofChat.map((_, index) => `a: event ${index + 1}`))
})
