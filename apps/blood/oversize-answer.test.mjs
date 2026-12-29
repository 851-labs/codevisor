import assert from "node:assert/strict"
import { test } from "node:test"

import { answerBodies, visibleBodies } from "./answer-bodies.mjs"
import { archivedConversation, conversation } from "./conversation.mjs"
import { chat, later, messageId, mirrorTranscript } from "./delivery-fixture.mjs"

const limit = 131_072
const previewSize = 24_000
const blockSize = 8192
const preview = "Unpublished text [report](./unpublished.md)".padEnd(previewSize, "x")
const notice = { user: false, notice: true, text: "Response too large to display." }

test("the newest answer at 131,073 units needs no reads and emits only a notice", async () => {
  const { expected, page, item } = fixture()
  const bodies = await answerBodies(page, unexpectedRead, unexpectedRead)
  const reply = conversation(expected, page, { bodies, streaming: true })

  assert.deepEqual(reply.lines, [notice])
  assert.equal(reply.truncated, undefined)
  const wire = JSON.stringify(reply)
  for (const value of [item.id, item.messageId, "Unpublished", "unpublished.md", "Private app"])
    assert.equal(wire.includes(value), false)
})

test("a notice leaves all 64 reads available for four 131,072-unit answers", async () => {
  const { expected, page, item, answer } = fixture()
  const text = "🌱".repeat(limit / 2)
  const older = Array.from({ length: 4 }, (_, index) =>
    previewAnswer(answer, index + 1, text.length, text.slice(0, previewSize))
  )
  page.items = [...older, item]
  mirrorTranscript(page)
  const { reads, read } = bodyReader(text, item.id)
  const bodies = await answerBodies(page, read, async () => structuredClone(page))
  const reply = conversation(expected, page, { bodies })

  assert.equal(reads.length, 64)
  assert.equal(reply.lines.length, 2)
  const [clipped, newest] = reply.lines
  assert.equal(clipped.message, older.at(-1).id)
  assert.ok(clipped.text.startsWith("🌱"))
  assert.ok(clipped.text.endsWith("… (response truncated)"))
  assert.equal(reply.truncated, true)
  assert.deepEqual(newest, notice)
})

test("confirming the newest answer drops a notice whose mirror became private", async () => {
  const { expected, page, item, answer } = fixture()
  const text = "a".repeat(previewSize) + " end"
  const newest = previewAnswer(answer, item.sequence + 1, text.length, text.slice(0, previewSize))
  page.items.push(newest)
  mirrorTranscript(page)
  const latest = structuredClone(page)
  latest.conversation[0].private = true
  latest.eventCursor++

  const { read } = bodyReader(text, item.id)
  const bodies = await answerBodies(page, read, async () => latest)
  const { lines } = conversation(expected, page, { bodies, positions: true })
  assert.equal(lines.length, 1)
  assert.equal(lines[0].message, newest.id)
  assert.equal(lines[0].text, text)
  assert.deepEqual([...visibleBodies(bodies, lines).keys()], [newest.id])
})

test("earlier history keeps the notice position, cursor and ordinary newest answer", async () => {
  const { expected, page, item, answer } = fixture()
  delete page.conversation
  page.hasNewer = true
  page.hasMore = true
  page.items.push({ ...answer, sequence: item.sequence + 1, text: "Next answer" })

  const bodies = await answerBodies(page, unexpectedRead, unexpectedRead, { earlier: true })
  const reply = conversation(expected, page, { bodies, positions: true })
  assert.deepEqual(reply.lines, [
    { ...notice, position: item.sequence },
    { user: false, text: "Next answer", seconds: -1, position: item.sequence + 1 }
  ])
  assert.equal(reply.history_first, item.sequence)
  assert.equal(reply.before, String(item.sequence))
  assert.equal(reply.truncated, undefined)
  assert.equal(visibleBodies(bodies, reply.lines).size, 0)
})

test("an archived import emits the same notice without optional message metadata", async () => {
  const { page, field, item } = fixture()
  delete item.messageId
  delete item.phase
  delete field.pageCount
  item.textResource.entryKey = "imported-text"
  mirrorTranscript(page)
  const archive = { ...page.session, isArchived: true, archivedAt: later }
  page.session = { ...archive }

  const bodies = await answerBodies(page, unexpectedRead, unexpectedRead)
  assert.deepEqual(archivedConversation(archive, page, bodies), [notice])
})

const quote = (id, label) =>
  `<codevisor-quote role="assistant" message="${id}">${label}</codevisor-quote>`

test("a later quote keeps its label without exposing the oversized answer's ID", async () => {
  const { expected, page, item, question } = fixture()
  const text = quote(item.id.toUpperCase(), "Report") + quote(messageId, "Other")
  page.items.push({ ...question, sequence: item.sequence + 1, text })
  mirrorTranscript(page)

  const bodies = await answerBodies(page, unexpectedRead, unexpectedRead)
  const { lines } = conversation(expected, page, { bodies, positions: true })
  assert.deepEqual(lines[0], { ...notice, position: item.sequence })
  assert.deepEqual(lines[1].quotes, [
    { start: 0, end: 12, label: "Report" },
    { start: 12, end: 23, label: "Other", target: messageId, role: "assistant" }
  ])
  assert.equal(JSON.stringify(lines).toLowerCase().includes(item.id), false)
})

for (const [reason, change] of [
  ["generating", ({ item }) => (item.isGenerating = true)],
  ["a user message", ({ item }) => (item.role = "user")],
  ["analysis", ({ item }) => (item.phase = "analysis")],
  ["private", ({ item }) => (item.metadata = { private: true })],
  ["from a bot", ({ page }) => (page.session.isBot = true)],
  ["on a partial page", ({ page }) => (page.partial = true)],
  ["from a hidden resource", ({ item }) => (item.textResource.hidden = true)],
  ["from a private field", ({ field }) => (field.audience = ["assistant"])],
  [
    "missing a valid item ID",
    ({ item }) => {
      item.id = "bad"
      item.textResource.itemId = item.id
    }
  ],
  ["missing the message ID for a message key", ({ item }) => delete item.messageId],
  ["using the wrong message key", ({ item }) => (item.textResource.entryKey = "message::other")],
  ["missing a text revision", ({ item }) => delete item.textRevision],
  ["at a stale revision", ({ field }) => field.revision++],
  ["at a stale generation", ({ field }) => field.generation++],
  ["missing a valid generation", ({ item }) => (item.textGeneration = null)],
  ["at an invalid item revision", ({ item }) => (item.revision = -1)],
  ["at a fractional position", ({ item }) => (item.textPosition = 0.5)],
  ["an odd byte length", ({ field }) => field.sizeBytes++],
  [
    "an unsafe byte length",
    ({ field }) => {
      field.sizeBytes = 2 ** 53
      delete field.pageCount
    }
  ],
  ["one page short", ({ field }) => field.pageCount--],
  ["one page too many", ({ field }) => field.pageCount++],
  ["short without a verifiable surrogate boundary", ({ item }) => (item.text = item.text.slice(1))]
]) {
  test("no notice or read when an oversized preview is " + reason, async () => {
    const source = fixture()
    change(source)
    mirrorTranscript(source.page)
    await assertWithheld(source)
  })
}

test("a missing, private or inconsistent session mirror suppresses the notice", async () => {
  const missing = fixture()
  delete missing.page.conversation
  await assertWithheld(missing)

  for (const change of [{ hidden: true }, { text: "different" }, { isGenerating: true }]) {
    const source = fixture()
    Object.assign(source.page.conversation[0], change)
    await assertWithheld(source)
  }
})

test("strict preview checks reject hidden markers, unsafe links and controls", async () => {
  for (const suffix of [
    "<codevisor-event>hidden",
    "&amp;lt;/CoDeViSoR-event&gt;",
    "&lt;codevis",
    "<code**visor**-event>",
    "[<code](private)visor-event>",
    "[label](unfinished",
    "[ref]: ./private",
    "\u202e",
    "\u0000",
    "\ud800"
  ]) {
    const source = fixture()
    source.item.text = suffix.padStart(previewSize, "a")
    mirrorTranscript(source.page)
    await assertWithheld(source)
  }
})

async function assertWithheld({ expected, page }) {
  const bodies = await answerBodies(page, unexpectedRead, unexpectedRead)
  assert.ok(!bodies?.size)
  const reply = conversation(expected, page, { bodies, streaming: true })
  assert.deepEqual(reply.lines, [])
}

function unexpectedRead() {
  assert.fail("Unexpected body or confirmation request")
}

function bodyReader(text, oversizedId) {
  const reads = []
  async function read(path) {
    assert.ok(!path.includes(oversizedId))
    const position = Number(path.split("=").at(-1))
    const start = position * blockSize
    const part = text.slice(start, start + blockSize)
    const chunk = { encoding: "text", position, revision: 1, text: part }
    if (start + blockSize < text.length) chunk.nextPosition = position + 1
    reads.push(path)
    return chunk
  }
  return { reads, read }
}

function fixture() {
  const { expected, detail: page } = chat()
  const [question, answer] = page.items
  const item = previewAnswer(answer, 5, limit + 1, preview)
  page.items = [item]
  mirrorTranscript(page)
  return { expected, page, item, field: item.textResource.fields[0], question, answer }
}

function previewAnswer(answer, sequence, units, text) {
  const id = "c77fc35e-8284-4156-91fa-d88069a58e7" + sequence
  const response = "response-" + sequence
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: units * 2,
    pageCount: Math.ceil(units / blockSize),
    revision: 7,
    generation: 1
  }
  return {
    ...answer,
    id,
    messageId: response,
    sequence,
    text,
    textPosition: 0,
    textRevision: field.revision,
    textGeneration: field.generation,
    textResource: { itemId: id, entryKey: "message::" + response, fields: [field] },
    startedAt: answer.createdAt,
    endedAt: later,
    hasDetails: true,
    apps: [
      {
        viewId: "report",
        serverId: "reports",
        serverName: "Private app",
        resourceUri: "ui://reports/unpublished",
        toolName: "open"
      }
    ]
  }
}
