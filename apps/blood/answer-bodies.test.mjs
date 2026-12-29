import assert from "node:assert/strict"
import { test } from "node:test"

import { answerBodies } from "./answer-bodies.mjs"
import { conversation } from "./conversation.mjs"
import { chat, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"

const itemId = "c77fc35e-8284-4156-91fa-d88069a58e70"
const entryKey = "message::" + messageId
const blockSize = 8192
const previewSize = 24_000
const longUnits = 128 * 1024
const byteBudget = 64 * 1024
const notice = "\n\n… (response truncated)"
const generation = 1
const revision = 7
const shiftedAnswer = ("a".repeat(blockSize - 1) + "🍤").padEnd(3 * blockSize - 1, "b") + "!"

test("a 23,999-unit preview can stop just before a surrogate pair", async () => {
  const preview = "é".repeat(previewSize - 1)
  const text = preview + "🌱 finished"
  const { item, open } = fixture(text, preview)
  const { bodies, reply } = await open()

  assert.equal(bodies.get(item), text)
  assert.equal(reply.lines.length, 1)
  assert.equal(reply.lines[0].text, text)
  assert.equal(reply.truncated, undefined)
})

test("a 23,999-unit preview cannot omit an ordinary character", async () => {
  const preview = "é".repeat(previewSize - 1)
  const { calls, open } = fixture(preview + "x finished", preview)

  assertWithheld(await open())
  assert.deepEqual(calls, [0, 1, 2])
})

for (const count of ["present", "absent"]) {
  test(`an 8,191-unit cut moves the final "!" to page four (pageCount ${count})`, async () => {
    const { field, calls, open } = fixture(shiftedAnswer)
    if (count === "absent") delete field.pageCount
    const { reply } = await open()

    assert.deepEqual(calls, [0, 1, 2, 3, "confirm"])
    assert.equal(reply.lines.length, 1)
    assert.equal(reply.lines[0].text, shiftedAnswer)
    assert.equal(reply.truncated, undefined)
  })
}

test("a plausible pageCount must agree with the actual terminal position", async () => {
  const { field, open } = fixture(shiftedAnswer)
  field.pageCount = 3

  assertWithheld(await open())
})

test("a terminal chunk missing two advertised bytes withholds the entire answer", async () => {
  const { chunks, calls, open } = fixture("a".repeat(3 * blockSize) + "done!")
  chunks.at(-1).text = "done"

  assertWithheld(await open())
  assert.deepEqual(calls, [0, 1, 2, 3])
})

test("a hidden tag split across chunks beyond 64 KiB suppresses the whole answer", async () => {
  const text = "<code".padStart(9 * blockSize, "a") + "visor-event>hidden"
  const { item, calls, open } = fixture(text)
  const { bodies, reply } = await open()

  assert.deepEqual(calls.slice(-3), [8, 9, "confirm"])
  assert.equal(bodies.get(item), text)
  assert.deepEqual(reply.lines, [])
})

test("long answers reserve space for the notice without splitting a grapheme", async () => {
  const lead = "é".repeat(previewSize)
  const prefix = lead + "x".repeat(byteBudget - Buffer.byteLength(lead + notice) - 1)
  const text = (prefix + "e\u0301").padEnd(longUnits, "z")
  const { page, item, chunks, calls, open } = fixture(text)
  const latest = structuredClone(page)
  latest.eventCursor++
  const { bodies, reply } = await open(latest)

  assert.deepEqual(calls.slice(-2), [chunks.length - 1, "confirm"])
  assert.equal(bodies.get(item), text)
  assert.equal(reply.truncated, true)
  assert.equal(reply.lines.length, 1)
  assert.equal(reply.lines[0].text, prefix + notice)
  assert.ok(Buffer.byteLength(reply.lines[0].text) <= byteBudget)
})

for (const [reason, change] of [
  ["the harness account changed", (page) => (page.session.harnessAccountId = "another")],
  ["the event cursor regressed", (page) => page.eventCursor--]
]) {
  test("confirmation rejects a complete long answer when " + reason, async () => {
    const { page, chunks, calls, open } = fixture("a".repeat(longUnits))
    const latest = structuredClone(page)
    change(latest)

    await assert.rejects(open(latest), /Answer ownership changed/)
    assert.deepEqual(calls.slice(-2), [chunks.length - 1, "confirm"])
  })
}

test("a newer text revision with an identical preview invalidates the fetched body", async () => {
  const { page, calls, open } = fixture(shiftedAnswer)
  const latest = structuredClone(page)
  latest.eventCursor++
  const [item] = latest.items
  item.textRevision++
  item.textResource.fields[0].revision = item.textRevision

  assertWithheld(await open(latest))
  assert.deepEqual(calls, [0, 1, 2, 3, "confirm"])
})

function assertWithheld({ bodies, reply }) {
  assert.ok(!bodies?.size)
  assert.deepEqual(reply.lines, [])
}

function answerPage(text, preview, pageCount) {
  const { detail: page, expected: route } = chat()
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: Buffer.byteLength(text, "utf16le"),
    pageCount,
    revision,
    generation
  }
  const item = page.items.at(-1)
  Object.assign(item, {
    id: itemId,
    messageId,
    startedAt: item.createdAt,
    endedAt: item.updatedAt,
    stopReason: "end_turn",
    text: preview,
    textPosition: 0,
    textRevision: revision,
    textGeneration: generation,
    textResource: { itemId, entryKey, fields: [field] }
  })
  page.items = [item]
  page.hasMore = true
  page.nextBefore = String(item.sequence)
  page.nextAfter = "after:" + item.sequence
  mirrorTranscript(page)
  return { page, route, item, field }
}

function fixture(text, preview = safePrefix(text, previewSize)) {
  const chunks = bodyPages(text)
  const { page, route, item, field } = answerPage(text, preview, chunks.length)
  const calls = []

  async function read(path) {
    const [endpoint, query] = path.split("?")
    assert.equal(endpoint, `sessions/${sessionId}/transcript/${itemId}/body`)
    const params = new URLSearchParams(query)
    assert.equal(params.get("key"), entryKey)
    assert.equal(params.get("field"), "text")
    const position = Number(params.get("position") ?? 0)
    assert.ok(chunks[position])
    calls.push(position)
    return chunks[position]
  }

  async function open(latest = structuredClone(page)) {
    const bodies = await answerBodies(page, read, async () => {
      calls.push("confirm")
      return latest
    })
    return { bodies, reply: conversation(route, page, { bodies }) }
  }

  return { page, item, field, chunks, calls, open, route }
}

function bodyPages(text) {
  const chunks = []
  while (text.length) {
    const position = chunks.length
    const part = safePrefix(text, blockSize)
    const chunk = { position, revision: generation, encoding: "text", text: part }
    text = text.slice(part.length)
    if (text.length) chunk.nextPosition = position + 1
    chunks.push(chunk)
  }
  return chunks
}

function safePrefix(text, limit) {
  if (text.length <= limit) return text
  const part = text.slice(0, limit)
  return part.isWellFormed() ? part : part.slice(0, -1)
}

test("an unphased completed answer supports zero generation, a split emoji and Worked", async () => {
  const text = "a".repeat(blockSize - 1) + "🛶" + "b".repeat(60_000)
  const { page, item, field, calls, chunks, open } = fixture(text)
  delete item.phase
  delete item.stopReason
  item.hasDetails = true
  item.revision = 41
  field.generation = 0
  item.textGeneration = 0
  for (const chunk of chunks) chunk.revision = 0
  mirrorTranscript(page)
  const { reply } = await open()
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 6, 7, 8, "confirm"])
  const [line] = reply.lines
  assert.ok(line.text.includes("🛶"))
  assert.ok(line.text.endsWith(notice))
  assert.ok(Buffer.byteLength(line.text) <= byteBudget)
  assert.equal(line.detail, "work:" + sessionId + ":" + itemId + ":41")
})

test("a bounded read stops before the next complete item and preserves its older cursor", async () => {
  const text = "<codevisor-event>hidden".padStart(longUnits, "a")
  const { page, item, chunks } = fixture(text)
  page.items = Array.from({ length: 5 }, (_, index) => {
    const row = structuredClone(item)
    row.id = itemId.slice(0, -1) + String(index)
    row.textResource.itemId = row.id
    row.sequence = index + 1
    return row
  })
  mirrorTranscript(page)
  let calls = 0
  const bodies = await answerBodies(
    page,
    async (path) => {
      calls++
      return chunks[Number(path.split("=").at(-1))]
    },
    async () => structuredClone(page),
    { earlier: true }
  )
  assert.equal(calls, 64)
  const reply = conversation(page.session, page, { bodies, positions: true })
  assert.deepEqual(reply.lines, [])
  assert.equal(reply.history_first, 2)
  assert.equal(reply.before, "2")
})

test("a legacy imported answer can lack phase, completion date and message ID", async () => {
  const text = "The full report. ".repeat(1500)
  const { page, item, chunks, route } = fixture(text)
  item.textResource.entryKey = "imported-text"
  for (const key of ["phase", "messageId", "endedAt", "stopReason"]) delete item[key]
  mirrorTranscript(page)
  let calls = 0
  const bodies = await answerBodies(
    page,
    async (path) => {
      assert.ok(path.endsWith("body?key=imported-text&field=text&position=" + calls))
      return chunks[calls++]
    },
    async () => structuredClone(page)
  )
  const reply = conversation(route, page, { bodies })
  assert.equal(calls, chunks.length)
  assert.equal(reply.lines[0].text, text)
})

test("the reader keeps subscript calls intact across body pages in a 60 KiB code fence", async () => {
  const rows = Array.from({ length: 1500 }, (_, i) => {
    const width = i < 229 ? 39 : 40
    if (i === 0) return "if rows[0]:".padEnd(width)
    if (i === 749) return "    handlers[i](TOKEN)".padEnd(width)
    if (i === 1499) return "    return final".padEnd(200)
    return ("    handle_row(" + i + ")").padEnd(width)
  })
  const text = "~~~py\n" + rows.join("\n") + "\n~~~"
  assert.equal(Buffer.byteLength(text), 60 * 1024)
  const { open, calls } = fixture(text)
  const { reply } = await open()
  assert.equal(reply.truncated, undefined)
  assert.equal(reply.lines.length, 1)
  assert.equal(reply.lines[0].text === text, true)
  assert.equal(calls.length, 9)
})
