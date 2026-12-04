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
