import { TranscriptBodyResource, type TranscriptBodyPage } from "@codevisor/api"
import { transcriptReadScenario } from "@codevisor/chat-store"
import { Schema } from "effect"
import { it, expect } from "vitest"

import { memoryDatabase, run } from "./test-support.js"

it("serves the advertised bodies and paged tool details of a streaming SQLite turn", async () => {
  const { db, session } = await memoryDatabase()
  const { prompt, answer, plan, rawOutput, events } = transcriptReadScenario()
  await run(
    db.appendEvent("session.output", session.id, {
      role: "user",
      text: prompt,
      messageId: "prompt",
      startsTurn: true
    })
  )
  for (const event of events) await run(db.appendEvent(event.kind, session.id, event.payload))
  const page = await run(db.getTranscriptPage(session.id, undefined, 32))
  const [user, assistant] = page.items
  expect(user!.textResource?.fields[0]?.pageCount).toBe(9)
  expect(assistant!.isGenerating).toBe(true)
  const read = async (resource: TranscriptBodyResource) => {
    const field = resource.fields[0]!
    const blocks: string[] = []
    for (let position = 0; position < field.pageCount!; position++) {
      const block: TranscriptBodyPage = (await run(
        db.getTranscriptBodyPage(
          session.id,
          resource.itemId,
          resource.entryKey,
          field.name,
          position
        )
      ))!
      expect(block).toMatchObject({
        position,
        encoding: field.encoding,
        revision: field.generation ?? field.revision
      })
      expect(block.nextPosition).toBe(position + 1 < field.pageCount! ? position + 1 : undefined)
      blocks.push(block.text)
    }
    return blocks.join("")
  }
  expect(await read(user!.textResource!)).toBe(prompt)
  expect(await read(assistant!.textResource!)).toBe(answer)
  expect(await read(assistant!.planResource!)).toBe(plan)
  const details = (await run(db.getTranscriptItemDetails(session.id, assistant!.id, "latest")))!
  expect(details.eventCursor).toBe(page.eventCursor)
  expect(details.previousBefore).toBeDefined()
  const earlier = (await run(
    db.getTranscriptItemDetails(session.id, assistant!.id, details.previousBefore)
  ))!
  expect(earlier.entries.map((entry) => entry.key)).toEqual([
    "tool:step-0",
    "tool:step-1",
    "tool:step-2",
    "tool:step-3"
  ])
  expect(earlier.previousBefore).toBeUndefined()
  expect(
    await run(db.getTranscriptItemDetails(session.id, assistant!.id, earlier.nextAfter))
  ).toEqual(details)
  const tool = details.entries.find((entry) => entry.key === "tool:read")!
  expect(tool.payload).toMatchObject({ isSnapshot: true, title: "Read" })
  const { detailResource } = Schema.decodeUnknownSync(
    Schema.Struct({ detailResource: TranscriptBodyResource })
  )(tool.payload)
  expect(JSON.parse(await read(detailResource))).toEqual(rawOutput)
})
