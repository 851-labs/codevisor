import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import { crc32 } from "node:zlib"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { mirrorTranscript, chat, messageId, sessionId } from "./delivery-fixture.mjs"
import { frameData } from "./frame.mjs"
import { copyResponse, pictureResponse } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { decodeThumbnail } from "./staging.mjs"
import { frameInputs } from "./transcript-thumbnails.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const prefix = "@picture:thumbnail:"
const failure = [Buffer.alloc(4)]
const rgba = Buffer.from([10, 128, 0, 64, 65, 12, 255, 255])
const limit = 4 * 1024 * 1024

function png() {
  return sharp(rgba, { raw: { width: 2, height: 1, channels: 4 } })
    .png()
    .toBuffer()
}

function response(bytes, body = bytes) {
  return new Response(body, {
    headers: { "Content-Length": String(bytes.length), "Content-Type": "image/png" }
  })
}

function fixture(bytes, overrides = {}) {
  const { expected, detail } = chat()
  const ref = { ...attachments[0], sizeBytes: bytes.length }
  const item = { ...detail.items[0], id: messageId, text: "", attachments: [ref] }
  detail.items = [item]
  mirrorTranscript(detail)
  const inspections = []
  const downloads = []
  const pictures = new ChatPictures({
    verify: () => true,
    inspect(tab) {
      inspections.push(tab)
      return detail
    },
    download(id) {
      downloads.push(id)
      return response(bytes)
    },
    ...overrides
  })

  function offer() {
    const page = conversation(expected, detail)
    pictures.offer(expected, detail, page)
    return page.lines[0].files
  }

  const [file] = offer()
  const thumbnail = pictures.thumbnail.bind(pictures)
  const request = (key = file.preview) => pictureResponse(prefix + key, null, null, thumbnail)
  return { expected, detail, ref, item, file, offer, request, pictures, inspections, downloads }
}

test("only the offered preview returns the exact unscaled RGBA packet and every read is fresh", async () => {
  const f = fixture(await png())
  for (const key of [f.ref.fileId, messageId, sessionId]) {
    assert.deepEqual(await f.request(key), failure)
  }
  assert.deepEqual(f.inspections, [])

  const packet = Buffer.from([0, 2, 0, 1, 10, 128, 0, 64, 65, 12, 255, 255, 0])
  assert.deepEqual(Buffer.concat(await f.request()), packet)
  assert.deepEqual(Buffer.concat(await f.request()), packet)
  assert.deepEqual(f.inspections, [f.expected, f.expected])
  assert.deepEqual(f.downloads, [f.ref.fileId, f.ref.fileId])

  f.item.revision++
  assert.deepEqual(await f.request(), failure)
  const [replacement] = f.offer()
  assert.deepEqual(await f.request(), failure)
  f.ref.name = "different.png"
  assert.deepEqual(await f.request(replacement.preview), failure)
  assert.equal(f.downloads.length, 2)
})

test("thumbnail routes reject aliases, paths, URLs, suffixes and copy requests before loading", async () => {
  const calls = []
  const load = (value) => calls.push(value)
  const key = messageId
  for (const route of [
    prefix,
    prefix + key.toUpperCase(),
    prefix + key + ":420x320@1000",
    prefix + key + "\n@send:{}",
    prefix + "../" + key,
    prefix + "https://example.invalid/" + key,
    "@picture:chat:thumbnail:" + key,
    "@picture:thumbnail:chat:" + key,
    "@picture:thumbnails:" + key
  ]) {
    assert.deepEqual(await pictureResponse(route, { picture: load }, load, load), failure)
  }
  assert.deepEqual(await pictureResponse(prefix + key, { picture: load }, load), failure)
  assert.deepEqual(await copyResponse("@copy-picture:thumbnail:" + key, null, load), failure)
  assert.deepEqual(calls, [])
})

function thumbnailResponse(picture) {
  return pictureResponse(prefix + messageId, null, null, () => picture)
}

test("large thumbnails have zero layers and invalid pixels never publish a partial header", async () => {
  const pixels = Buffer.alloc(640 * 560 * 4, 10)
  assert.deepEqual(await thumbnailResponse({ width: 640, height: 560, pixels }), [
    Buffer.from([2, 128, 2, 48]),
    pixels,
    Buffer.from([0])
  ])
  for (const [width, height, bytes] of [
    [641, 1, 2564],
    [1, 561, 2244],
    [1, 1, 3],
    [0, 1, 0]
  ]) {
    assert.deepEqual(
      await thumbnailResponse({ width, height, pixels: Buffer.alloc(bytes) }),
      failure
    )
  }
})

test("a new offer limits automatic reads to its last eight previews while keeping the gallery", async () => {
  const bytes = await png()
  const f = fixture(bytes)
  f.item.attachments.push(...Array.from({ length: 8 }, (_, i) => ({ ...f.ref, fileId: token(i) })))
  const files = f.offer()
  assert.deepEqual(files[0], f.file)
  assert.deepEqual(await f.request(), failure)
  assert.deepEqual(f.inspections, [])
  assert.deepEqual(await f.pictures.read(f.file.preview), bytes)
  assert.deepEqual((await f.request(files[1].preview))[1], rgba)
  assert.deepEqual(f.downloads, [f.ref.fileId, token(0)])
})

test("4 MiB is inclusive and larger originals stay available without an automatic download", async () => {
  const bytes = Buffer.alloc(limit + 1)
  const f = fixture(bytes)
  assert.deepEqual(f.file, {
    id: f.ref.fileId,
    name: f.ref.name,
    image: true,
    preview: f.file.preview
  })
  assert.deepEqual(await f.request(), failure)
  assert.deepEqual(f.downloads, [])
  assert.deepEqual(await f.pictures.read(f.file.preview), bytes)

  f.ref.sizeBytes = limit
  const [atLimit] = f.offer()
  assert.deepEqual(await f.request(atLimit.preview), failure)
  assert.deepEqual(f.downloads, [f.ref.fileId, f.ref.fileId])
})

test("a changed local chat, machine or file response cannot supply pixels", async () => {
  const bytes = await png()
  for (const change of [{ isArchived: true }, { serverId: "elsewhere" }]) {
    const f = fixture(bytes)
    Object.assign(f.detail.session, change)
    assert.deepEqual(await f.request(), failure)
    assert.deepEqual(f.downloads, [])
  }

  let current = true
  const changed = fixture(bytes, {
    verify: () => current,
    download() {
      current = false
      return response(bytes)
    }
  })
  assert.deepEqual(await changed.request(), failure)
  assert.equal(current, false)

  const mismatched = response(bytes)
  mismatched.headers.set("content-type", "image/jpeg")
  const malformed = fixture(bytes, { download: () => mismatched })
  assert.deepEqual(await malformed.request(), failure)
  assert.deepEqual(await fixture(Buffer.from("<svg/>")).request(), failure)
})

test("the file deadline cancels a stalled body even after all advertised bytes arrive", async (t) => {
  const bytes = await png()
  const deadline = new AbortController()
  const waiting = Promise.withResolvers()
  let cancelled = false
  let stream
  const body = new ReadableStream(
    {
      start(controller) {
        stream = controller
        controller.enqueue(bytes)
      },
      pull() {
        waiting.resolve("reading")
      },
      cancel() {
        cancelled = true
      }
    },
    { highWaterMark: 0 }
  )
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal)
  const f = fixture(bytes, { download: () => response(bytes, body) })
  const pending = f.request()
  try {
    assert.equal(await Promise.race([waiting.promise, pending]), "reading")
    assert.equal(timeout.mock.calls[0].arguments[0], 1500)
    assert.equal(cancelled, false)
    deadline.abort()
    assert.equal(cancelled, true)
  } finally {
    if (!cancelled) stream.close()
    assert.deepEqual(await pending, failure)
  }
})

test("thumbnail decoding fits the oriented raster and checks input pixels before resizing", async () => {
  const create = { width: 1120, height: 112, channels: 3, background: "#ff0000" }
  const wide = await sharp({ create }).png().toBuffer()
  const rotated = await sharp({ create }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  for (const [bytes, width, height] of [
    [wide, 640, 64],
    [rotated, 56, 560]
  ]) {
    const image = await decodeThumbnail(bytes)
    assert.deepEqual([image.width, image.height], [width, height])
    assert.equal(image.pixels.length, width * height * 4)
  }
  const oversized = await png()
  oversized.writeUInt32BE(8000, 16)
  oversized.writeUInt32BE(6001, 20)
  oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29)
  await assert.rejects(decodeThumbnail(oversized), /pixel limit/)
})

function token(index) {
  return "abcb4409-1db4-4c69-9a9a-" + String(index).padStart(12, "0")
}

function userLine(...indices) {
  const files = indices.map((index) => ({
    id: token(index + 100),
    name: index + ".png",
    image: true,
    preview: token(index)
  }))
  return { user: true, files }
}

function pixel(index) {
  return { width: 1, height: 1, pixels: Buffer.from([index, 10, 0, 255]) }
}

test("variants share one sequential newest-first selection and only successful packets precede JSON", async () => {
  const mixed = userLine(7, 8, 9, 10, 10)
  mixed.files.push({ image: false, preview: token(11) }, { image: true, preview: "invalid" })
  const page = {
    route: sessionId,
    ok: true,
    lines: [userLine(1, 2, 3), userLine(4, 5, 6), mixed, { ...userLine(12), user: false }]
  }
  const navigation = { workspaces: [{ home: { id: sessionId }, tabs: [] }] }
  const flags = { worktree: true, tab: sessionId, scale: "1" }
  const data = await frameData(flags, navigation, () => page)
  const before = structuredClone(data)
  const calls = []
  const first = Promise.withResolvers()
  const release = Promise.withResolvers()
  async function thumbnail(key) {
    calls.push(key)
    if (key === token(10)) {
      first.resolve("started")
      await release.promise
    }
    if (key === token(9)) throw new Error("unavailable")
    if (key === token(5)) return { ...pixel(5), pixels: Buffer.alloc(3) }
    return pixel(Number(key.slice(-2)))
  }

  const preparing = frameInputs(data, { thumbnail, metal: "shader" })
  try {
    assert.equal(await Promise.race([first.promise, preparing]), "started")
    assert.deepEqual(calls, [token(10)])
  } finally {
    release.resolve()
  }
  const inputFor = await preparing
  const successful = [10, 8, 7, 6, 4, 3]
  const entries = successful.flatMap((index) => [
    Buffer.from(token(index), "ascii"),
    Buffer.from([0, 1, 0, 1, index, 10, 0, 255, 0])
  ])
  for (const display of [{}, { width: 420, scale: 2, dark: true }]) {
    const { mode, input } = await inputFor(display)
    const startup = JSON.stringify({ ...before, ...display, metal: "shader" }) + "\n"
    assert.equal(mode, "--frame-thumbnails")
    assert.deepEqual(input, Buffer.concat([Buffer.from([6]), ...entries, Buffer.from(startup)]))
  }
  assert.deepEqual(calls, [10, 9, 8, 7, 6, 5, 4, 3].map(token))
  assert.deepEqual(data, before)
})

test("only the selected local chat page can supply a frame thumbnail", async () => {
  const page = { ok: true, route: sessionId, lines: [userLine(1)] }
  const other = { ...page, route: messageId, lines: [userLine(2)] }
  const calls = []
  const thumbnail = (key) => {
    calls.push(key)
    return pixel(1)
  }
  for (const data of [
    { activity: other },
    { split: other },
    { page, bots: {} },
    { page, archive: {} },
    { page, new_tab: "right" },
    { page, side_chat: true },
    { page, file: other, follow: "README.md" },
    { page: { ...page, route: "work:" + sessionId } },
    { page: { ...page, route: "bot:" + sessionId } },
    { page: { ...page, route: "archive:" + sessionId } },
    { page: { ...page, archived: true } },
    { page: { ...page, bot_scope: "private" } },
    { page: { ...page, document: "" } },
    { page: { ...page, ok: false } },
    { page: { ...page, waiting: true } }
  ]) {
    const inputFor = await frameInputs(data, { thumbnail })
    const { mode, input } = await inputFor({})
    assert.equal(mode, "--frame")
    assert.equal(input, JSON.stringify(data) + "\n")
  }
  assert.deepEqual(calls, [])
  const inputFor = await frameInputs({ page, split: other, activity: other }, { thumbnail })
  assert.equal((await inputFor({})).mode, "--frame-thumbnails")
  assert.deepEqual(calls, [token(1)])
})

test("all failures keep the original chips and separate picture frames exclude thumbnails", async () => {
  const page = { ok: true, route: sessionId, lines: [userLine(1, 2)] }
  const startup = JSON.stringify({ page }) + "\n"
  const calls = []
  const thumbnail = (key) => {
    calls.push(key)
    throw new Error("unavailable")
  }
  const inputFor = await frameInputs({ page }, { thumbnail })
  const plain = await inputFor({})
  assert.equal(plain.mode, "--frame")
  assert.equal(plain.input, startup)
  assert.deepEqual(calls, [token(2), token(1)])

  for (const data of [{ page }, { page, lightbox: token(1) }]) {
    const pictureFor = await frameInputs({ ...data, image: pixel(42) }, { thumbnail })
    const { mode, input } = await pictureFor({})
    assert.equal(mode, "--frame-picture")
    assert.deepEqual(
      input,
      Buffer.concat([
        Buffer.from([0, 1, 0, 1, 42, 10, 0, 255, 0]),
        Buffer.from(JSON.stringify(data) + "\n")
      ])
    )
  }
  assert.equal(calls.length, 2)
})
