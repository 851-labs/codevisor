import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { chat } from "./delivery-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"

const historyKey = "opaque:left/1"
const bytes = Buffer.from(
  "47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
  "hex"
)
const image = {
  ...attachments[0],
  name: "pixel.gif",
  mimeType: "image/gif",
  sizeBytes: bytes.length
}
const unavailable = { message: "Image unavailable" }

function id(index) {
  return "780229ea-dfc9-42cc-bbb4-" + String(index).padStart(12, "0")
}

function photo(sequence, fields = {}) {
  return { id: id(sequence), sequence, text: "", attachments: [{ ...image }], ...fields }
}

function fixture(inspect = (page) => page) {
  const { expected, detail } = chat()
  const sources = new Map()
  const inspections = []
  const downloads = []
  const pictures = new ChatPictures({
    verify: () => true,
    inspect(tab, locator) {
      inspections.push({ tab, locator })
      return inspect(structuredClone(sources.get(tab.id + ":" + locator.id)))
    },
    download(fileId) {
      downloads.push(fileId)
      return new Response(bytes, {
        headers: { "Content-Type": image.mimeType, "Content-Length": String(bytes.length) }
      })
    }
  })

  function offer(rows, { tab = expected, key = historyKey, cursor = 500, request, position } = {}) {
    const session = { ...detail.session, id: tab.id }
    const items = rows.map((row) => ({ ...detail.items[0], ...row, sessionId: tab.id }))
    const page = { session, items, eventCursor: cursor }
    const reply = conversation(tab, page)
    reply.history_key = key
    reply.history_first = items[0]?.sequence ?? 0
    reply.cursor = cursor
    if (request !== undefined) reply.history_request = String(request)
    for (const line of reply.lines) {
      line.position = position ?? items.find((item) => item.id === line.message).sequence
    }
    for (const item of items) {
      const fresh = { session, items: [item], eventCursor: 510 }
      sources.set(tab.id + ":" + item.id, structuredClone(fresh))
    }

    pictures.offer(tab, page, reply)
    return reply.lines.flatMap((line) => line.files ?? []).map((file) => file.preview)
  }

  return { pictures, expected, offer, inspections, downloads }
}

async function revoked(f, ...tokens) {
  const count = f.inspections.length
  for (const token of tokens) {
    assert.equal(typeof token, "string")
    await assert.rejects(f.pictures.read(token), unavailable)
  }
  assert.equal(f.inspections.length, count)
}

async function thumbnail(f, token) {
  const picture = await f.pictures.thumbnail(token)
  assert.deepEqual(picture, { width: 1, height: 1, pixels: Buffer.from([255, 255, 255, 255]) })
}

test("prepends and overlapping tails keep the original tab and item locators", async () => {
  const f = fixture()
  const tab = { ...f.expected }
  const [prior, stable, old] = f.offer([photo(30), photo(31), photo(32)])
  const earlier = photo(15, { messageId: id(80) })
  const [first] = f.offer([earlier], { request: 30, cursor: 501 })
  const [same, changed] = f.offer([photo(31), photo(32, { revision: 2 }), photo(35)], {
    cursor: 502
  })
  assert.equal(same, stable)
  assert.notEqual(changed, old)
  await revoked(f, old)

  f.expected.pane = "other"
  earlier.attachments[0].name = "edited.gif"
  for (const token of [first, prior, same, changed]) {
    assert.deepEqual(await f.pictures.read(token), bytes)
  }
  assert.deepEqual(
    f.inspections,
    [15, 30, 31, 32].map((sequence) => ({
      tab,
      locator: { id: id(sequence), sequence, historyKey }
    }))
  )
  assert.deepEqual(f.downloads, Array(4).fill(image.fileId))
})

test("a refreshed range revokes hidden and missing rows up to the request cursor", async () => {
  const f = fixture()
  const [left, hidden, missing, removed, right, end] = f.offer(
    [7, 8, 9, 10, 11, 12].map((sequence) => photo(sequence))
  )
  const rows = [photo(8, { hidden: true }), photo(10, { attachments: [] })]
  assert.deepEqual(f.offer(rows, { request: 11, cursor: 501 }), [])
  await revoked(f, hidden, missing, removed)

  assert.deepEqual(f.offer([photo(11)], { cursor: 502 }), [right])
  await revoked(f, end)
  f.offer([], { cursor: 501, key: "stale" })
  assert.deepEqual(await f.pictures.read(left), bytes)
  assert.deepEqual(await f.pictures.read(right), bytes)
  f.offer([], { cursor: 503 })
  await revoked(f, left, right)
})

test("a new history or replaced tab revokes only that pane's handles", async () => {
  const f = fixture()
  const tab = { ...f.expected, id: id(90), pane: "right" }
  const [left] = f.offer([photo(10)])
  const [right] = f.offer([photo(10)], { tab, key: "peer" })
  assert.notEqual(right, left)
  const [reset] = f.offer([photo(10)], { key: "reset" })
  assert.notEqual(reset, left)
  await revoked(f, left)
  await thumbnail(f, reset)

  f.expected.checkout = "replacement"
  const full = Array.from({ length: 8 }, (_, index) => photo(10 + index))
  const [replaced] = f.offer(full, { key: "reset" })
  assert.notEqual(replaced, reset)
  await revoked(f, reset)
  await thumbnail(f, replaced)
  await thumbnail(f, right)
  assert.deepEqual(f.inspections.at(-1), {
    tab,
    locator: { id: id(10), sequence: 10, historyKey: "peer" }
  })
  assert.deepEqual(await f.pictures.read(replaced), bytes)

  f.pictures.offer(f.expected, undefined, { route: f.expected.id, ok: false })
  await revoked(f, replaced)
  assert.deepEqual(await f.pictures.read(right), bytes)
})

test("only the newest eight files of the merged chat can load thumbnails", async () => {
  const f = fixture()
  const tail = Array.from({ length: 7 }, (_, index) => photo(30 + index))
  const recent = f.offer(tail)
  const pair = photo(29, { attachments: [image, { ...image, fileId: id(99) }] })
  const [old, eighth] = f.offer([pair], { request: 30 })
  await assert.rejects(f.pictures.thumbnail(old), unavailable)
  assert.deepEqual(f.inspections, [])
  await thumbnail(f, eighth)
  await thumbnail(f, recent.at(-1))
  assert.deepEqual(f.downloads, [id(99), image.fileId])
  assert.deepEqual(await f.pictures.read(old), bytes)

  f.offer([...tail, photo(37)])
  await assert.rejects(f.pictures.thumbnail(eighth), unavailable)
  assert.deepEqual(await f.pictures.read(eighth), bytes)
  f.offer(tail)
  await thumbnail(f, eighth)
})

test("a moved item needs a new handle and only its exact position can be offered", async () => {
  const f = fixture()
  const [original] = f.offer([photo(4)])
  const [moved] = f.offer([photo(7, { id: id(4) })])
  assert.notEqual(moved, original)
  await revoked(f, original)
  assert.deepEqual(await f.pictures.read(moved), bytes)

  assert.deepEqual(f.offer([photo(7)], { position: 8 }), [undefined])
  await revoked(f, moved)
  assert.deepEqual(f.offer([photo(8)], { request: 8 }), [undefined])
  assert.deepEqual(f.offer([photo(9, { sequence: Number.MAX_SAFE_INTEGER })]), [undefined])
})

test("a changed or ambiguous item fails inspection and retires its handle", async () => {
  for (const change of [
    (page) => page.items.push(photo(8, { sessionId: page.session.id })),
    (page) => (page.items[0].sequence = 8),
    (page) => (page.items[0].id = id(8)),
    (page) => (page.items[0].revision = 2),
    (page) => (page.items[0].hidden = true),
    (page) => (page.items[0].attachments[0].name = "other.gif"),
    (page) => (page.session.workspaceId = "replacement"),
    (page) => (page.session.isArchived = true)
  ]) {
    const f = fixture((page) => {
      change(page)
      return page
    })
    const [token] = f.offer([photo(7)], { request: 12 })
    await assert.rejects(f.pictures.read(token), unavailable)
    assert.equal(f.inspections.length, 1)
    assert.deepEqual(f.downloads, [])
    await revoked(f, token)
  }
})

test("a stale lookup cannot supply bytes or invalidate a newer view", async () => {
  let cursor = 500
  const f = fixture((page) => ({ ...page, eventCursor: cursor }))
  const [token] = f.offer([photo(10)])
  f.offer([photo(2)], { request: 10, cursor: 501 })
  await assert.rejects(f.pictures.read(token), unavailable)
  assert.deepEqual(f.downloads, [])
  cursor = 501
  assert.deepEqual(await f.pictures.read(token), bytes)
})

test("replacing a historical item during inspection stops the pending download", async () => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const f = fixture(async (page) => {
    entered.resolve("inspecting")
    await release.promise
    return page
  })
  const [token] = f.offer([photo(7)])
  const pending = assert.rejects(f.pictures.read(token), unavailable)
  try {
    assert.equal(await Promise.race([entered.promise, pending]), "inspecting")
    f.offer([photo(7, { revision: 2 })])
  } finally {
    release.resolve()
    await pending
  }
  assert.deepEqual(f.downloads, [])
})

test("long histories evict older offers but keep recent thumbnails and new rows", async () => {
  const f = fixture()
  const files = Array.from({ length: 10 }, (_, index) => ({ ...image, fileId: id(500 + index) }))
  const batch = (first) =>
    Array.from({ length: 32 }, (_, index) => photo(first + index, { attachments: files }))
  const tail = f.offer(batch(129))
  for (const first of [97, 65, 33]) f.offer(batch(first), { request: first + 32 })
  const earlier = f.offer(batch(1), { request: 33 })
  await revoked(f, tail[0])
  await thumbnail(f, tail.at(-1))
  assert.deepEqual(await f.pictures.read(earlier[0]), bytes)
})
