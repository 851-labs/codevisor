import { expect, it } from "vitest"

import { memoryDatabase, run } from "./test-support.js"

it("remembers closed replies until their capture is cleared, and forgets a deleted chat's", async () => {
  const { db, session } = await memoryDatabase()
  await run(db.appendEvent("session.updated", session.id, { turnId: "t", turnState: "started" }))
  await run(
    db.appendEvent("session.output", session.id, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "See ./notes.md" }
    })
  )
  const [text] = await run(db.listOpenAssistantTexts(session.id))
  if (text === undefined) throw new Error("The reply should be open")

  await run(db.markTextCapturesPending([text]))
  await run(db.markTextCapturesPending([text]))
  expect(await run(db.listPendingTextCaptures)).toEqual([{ ...text, sessionId: session.id }])

  await run(db.clearTextCaptures([text]))
  expect(await run(db.listPendingTextCaptures)).toEqual([])

  await run(db.markTextCapturesPending([text]))
  await run(db.deleteSession(session.id))
  expect(await run(db.listPendingTextCaptures)).toEqual([])
})
