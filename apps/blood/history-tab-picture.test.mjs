import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { chat, messageId } from "./delivery-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"

const historyKey = "opaque:original"
const earlier = { id: messageId, sequence: 14 }
const tail = { id: "d8155103-11b5-4af7-b305-954e65425ec7", sequence: 15 }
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

function fixture({ inspectionCursor = 510 } = {}) {
  const { expected: tab, detail } = chat()
  const other = { ...tab, id: "780229ea-dfc9-42cc-bbb4-94336dcf976c" }
  const past = { ...earlier, attachments: fileIds.map((fileId) => ({ ...image, fileId })) }
  const recent = { ...tail, attachments: [{ ...image }] }
  const sources = new Map()
  const calls = []
  const pictures = new ChatPictures({
    verify: () => true,
    inspect(expected, locator) {
      calls.push({ tab: expected, locator })
      return structuredClone(sources.get(expected.id + ":" + locator.id))
    },
    download(fileId) {
      calls.push({ download: fileId })
      return new Response(bytes, {
        headers: { "Content-Type": image.mimeType, "Content-Length": String(bytes.length) }
      })
    }
  })

  function offer(expected, key, cursor, before) {
    const session = { ...detail.session, id: expected.id }
    const hasNewer = before !== undefined
    const row = hasNewer ? past : recent
    const item = { ...detail.items[0], ...row, sessionId: expected.id, text: "" }
    const page = { session, items: [item], eventCursor: cursor, hasMore: true, hasNewer }
    const reply = conversation(expected, page, { positions: true })
    reply.history_key = key
    reply.cursor = cursor
    if (hasNewer) reply.history_request = before

    const source = { ...page, eventCursor: inspectionCursor }
    sources.set(expected.id + ":" + row.id, structuredClone(source))
    pictures.offer(expected, page, reply)
    return reply
  }

  const latest = offer(tab, historyKey, 500)
  const [original, preview] = tokens(offer(tab, historyKey, 501, latest.before))
  return { tab, other, pictures, calls, offer, original, preview }
}

function tokens(reply) {
  return reply.lines[0].files.map(({ preview }) => {
    assert.match(preview, pictureKey)
    return preview
  })
}

async function denied(f, ...handles) {
  const count = f.calls.length
  for (const token of handles) {
    await assert.rejects(f.pictures.read(token), unavailable)
    await assert.rejects(f.pictures.thumbnail(token), unavailable)
  }
  assert.equal(f.calls.length, count)
}

test("a same-pane switch hides earlier pictures until their tab returns", async () => {
  const f = fixture()
  const [other] = tokens(f.offer(f.other, "opaque:other", 502))
  await denied(f, f.original, f.preview)

  f.offer({ ...f.tab }, historyKey, 503)
  await denied(f, other)
  assert.deepEqual(await f.pictures.read(f.original), bytes)
  assert.deepEqual(await f.pictures.thumbnail(f.preview), {
    width: 1,
    height: 1,
    pixels: Buffer.from([255, 255, 255, 255])
  })
  const inspection = { tab: f.tab, locator: { ...earlier, historyKey } }
  assert.deepEqual(f.calls, [
    inspection,
    { download: fileIds[0] },
    inspection,
    { download: fileIds[1] }
  ])
})

test("a stale tail cannot reactivate a dormant tab's earlier pictures", async () => {
  const f = fixture()
  f.offer(f.other, "opaque:other", 502)
  f.offer(f.tab, historyKey, 500)
  await denied(f, f.original, f.preview)
})

test("restored pictures require an inspection current with the returning tail", async () => {
  const f = fixture({ inspectionCursor: 502 })
  f.offer(f.other, "opaque:other", 502)
  f.offer(f.tab, historyKey, 503)

  await assert.rejects(f.pictures.read(f.original), unavailable)
  assert.deepEqual(f.calls, [{ tab: f.tab, locator: { ...earlier, historyKey } }])
})

async function expectNewTokens(f, tab, key) {
  const latest = f.offer(tab, key, 503)
  await denied(f, f.original, f.preview)

  const [replacement] = tokens(f.offer(tab, key, 504, latest.before))
  await denied(f, f.original, f.preview)
  assert.deepEqual(await f.pictures.read(replacement), bytes)
  assert.deepEqual(f.calls, [
    { tab, locator: { ...earlier, historyKey: key } },
    { download: fileIds[0] }
  ])
}

test("returning with a changed history key retires the original tokens", async () => {
  const f = fixture()
  f.offer(f.other, "opaque:other", 502)
  await expectNewTokens(f, f.tab, "opaque:reset")

  f.offer(f.tab, historyKey, 501)
  await denied(f, f.original, f.preview)
})

test("a different tab cannot restore tokens by presenting the same history key", async () => {
  const f = fixture()
  f.offer(f.other, "opaque:other", 502)
  const third = { ...f.tab, id: "3dcc457e-09fa-401d-b9d9-19512ed09c7f" }
  await expectNewTokens(f, third, historyKey)
})
