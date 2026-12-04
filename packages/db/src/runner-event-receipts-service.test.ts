import { expect, it, onTestFinished } from "vitest"

import { makeDatabase } from "./index.js"
import { run, tempDatabase } from "./test-support.js"

it("remembers the last runner event saved for each chat and journal, never moving back", async () => {
  const filename = tempDatabase()
  const db = await run(makeDatabase({ filename, serverId: "machine-a" }))
  await run(db.recordRunnerEventReceipt("journal-1", "chat-1", 4))
  await run(db.recordRunnerEventReceipt("journal-1", "chat-1", 3))
  await run(db.recordRunnerEventReceipt("journal-1", "chat-2", 9))
  await run(db.recordRunnerEventReceipt("journal-2", "chat-1", 1))
  await run(db.close)

  const reopened = await run(makeDatabase({ filename, serverId: "machine-a" }))
  onTestFinished(() => run(reopened.close))
  expect(await run(reopened.readRunnerEventReceipts("journal-1"))).toEqual(
    new Map([
      ["chat-1", 4],
      ["chat-2", 9]
    ])
  )
  expect(await run(reopened.readRunnerEventReceipts("journal-3"))).toEqual(new Map())
})
