import { expect, it } from "vitest"

import { memoryDatabase, run } from "./test-support.js"

it("knows which message holds a record, without reading the chat", async () => {
  const { db, session } = await memoryDatabase()
  for (const at of [0, 1, 2]) {
    await run(db.appendConversationItem(session.id, "user", `m-${at}`, `Message ${at}`, false))
  }
  const { items } = await run(db.getTranscriptPage(session.id, undefined, 8))
  const positionOf = (record: string) => run(db.getTranscriptRecordPosition(session.id, record))
  const [first, second] = [await positionOf(items[0]!.id), await positionOf(items[1]!.id)]

  expect(second! - first!).toBeGreaterThan(0)
  expect(await positionOf(`${items[1]!.id}:tool:read`)).toBe(second)
  expect(await positionOf(`${items[1]!.id}more`)).toBeUndefined()
  expect(await positionOf("nothing")).toBeUndefined()
  const page = await run(db.getTranscriptPage(session.id, second! + 1, 1))
  expect(page.items.map(({ id }) => id)).toEqual([items[1]!.id])
})
