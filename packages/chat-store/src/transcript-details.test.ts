import { expect, it } from "vitest"

import {
  detailPage,
  detailWindow,
  renderDetailEntry,
  transcriptDetailCursor
} from "./transcript-details.js"

const row = {
  key: "tool:☃",
  position: 12,
  revision: 14,
  category: "tool",
  textLength: 0,
  payload: JSON.stringify({
    sessionUpdate: "tool_call",
    toolCallId: "☃",
    title: "Build",
    input: "large"
  })
}

const encodeCursor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")

it("accepts older UTF-8 cursors without a direction and rejects unusable boundaries", () => {
  const legacy = { position: 12, key: "tool:☃" }
  expect(transcriptDetailCursor(encodeCursor(legacy))).toEqual(legacy)
  expect(transcriptDetailCursor("!")).toBeUndefined()
  for (const invalid of [{}, { ...legacy, reverse: 1 }, { ...legacy, key: "a\u0000b" }]) {
    expect(transcriptDetailCursor(encodeCursor(invalid))).toBeUndefined()
  }
})

it("anchors reverse pages to the oldest included child even with a parent header", () => {
  const parent = renderDetailEntry("turn", row, {})
  const child = {
    key: "question:q",
    position: 18,
    revision: 19,
    payload: { parentToolCallId: "☃", message: "雪".repeat(17_000) }
  }
  const older = { ...child, position: 17, key: "question:older" }
  const window = detailWindow([child, older, parent], transcriptDetailCursor("latest")!)
  expect(window.parentKeys).toEqual(["tool:☃"])
  const page = detailPage(window, [parent], false)
  expect(page.entries.map((entry) => entry.key)).toEqual(["tool:☃", "question:q"])
  expect(page.entries[0]?.payload).toEqual({
    sessionUpdate: "tool_call",
    toolCallId: "☃",
    title: "Build",
    isSnapshot: true,
    statePosition: 12,
    stateRevision: 14
  })
  expect(page.nextAfter).toBeUndefined()
  expect(JSON.parse(Buffer.from(page.previousBefore!, "base64url").toString())).toEqual({
    position: 18,
    key: "question:q",
    reverse: true
  })
})

it("advances past a single oversized entry and never emits a cursor for an empty page", () => {
  const cursor = transcriptDetailCursor()!
  const text = "\u0001".repeat(17_000)
  const message = renderDetailEntry(
    "turn",
    {
      ...row,
      category: "text",
      key: "imported",
      textLength: text.length,
      payload: "{}"
    },
    { text }
  )
  const page = detailPage(
    detailWindow([message, renderDetailEntry("turn", row, {})], cursor),
    [],
    false
  )
  expect(page.entries).toMatchObject([
    {
      payload: {
        sessionUpdate: "agent_message_patch",
        messageId: "imported",
        totalLength: 17_000,
        generation: 0
      }
    }
  ])
  expect(JSON.parse(Buffer.from(page.nextAfter!, "base64url").toString())).toEqual({
    position: 12,
    key: "imported",
    reverse: false
  })
  expect(detailPage(detailWindow([], cursor), [], true)).toEqual({ entries: [] })
})

it("exposes a plan body only when its preview is incomplete", () => {
  const plan = {
    ...row,
    category: "plan",
    key: "plan",
    payload: '{"sessionUpdate":"plan_document"}',
    textLength: 6
  }
  const textResource = {
    itemId: "turn",
    entryKey: "plan",
    fields: [{ name: "text", revision: 14, encoding: "text" as const, sizeBytes: 12 }]
  }
  const render = (text: string) => renderDetailEntry("turn", plan, { text, textResource }).payload
  expect(render("first")).toMatchObject({
    markdown: "first",
    stateRevision: 14,
    detailResource: textResource
  })
  expect(render("first!")).toEqual({
    sessionUpdate: "plan_document",
    markdown: "first!",
    stateRevision: 14
  })
})
