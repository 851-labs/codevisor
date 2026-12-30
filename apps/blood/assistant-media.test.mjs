import assert from "node:assert/strict"
import { test } from "node:test"

import { assistantMedia } from "./assistant-media.mjs"
import { ChatPictures, originalBytes } from "./chat-pictures.mjs"
import { chat, messageId, mirrorTranscript } from "./delivery-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { thumbnailTokens } from "./transcript-thumbnails.mjs"

const [image, notes] = attachments
const maxBytes = 500 * 1024 * 1024
const unavailable = { message: "Image unavailable" }
const bytes = Buffer.from(
  "47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
  "hex"
)
const gif = { ...image, name: "pixel.gif", mimeType: "image/gif", sizeBytes: bytes.length }
const generated = {
  fileId: "generated-" + "0123456789abcdef".repeat(4),
  name: "Generated image.png",
  mimeType: "image/png",
  sizeBytes: 812,
  kind: "image"
}

function fixture(files = [generated], change = {}) {
  const { expected, detail } = chat()
  const item = {
    ...detail.items[1],
    id: messageId,
    hasDetails: true,
    text: "",
    attachments: structuredClone(files),
    ...change
  }
  detail.items = [item]
  mirrorTranscript(detail)
  detail.conversation = structuredClone(detail.conversation)
  return { expected, page: detail, item, copy: detail.conversation[0] }
}

function media(files, change) {
  const { item, page } = fixture(files, change)
  return assistantMedia(item, page)
}

test("returns ordered server references for final answers and attachment-only history", () => {
  const files = [notes, generated, image]
  const { item, page } = fixture(files, { text: "Here are the files." })
  const before = structuredClone(page)
  const result = assistantMedia(item, page)
  assert.deepEqual(result, files)
  assert.notEqual(result[1], item.attachments[1])
  assert.deepEqual(page, before)

  delete page.conversation
  delete item.phase
  item.text = ""
  assert.deepEqual(assistantMedia(item, page), files)
})

test("an absent or empty list is distinct from malformed and unbound media", () => {
  const text = "![unbound](https://attachments.codevisor.invalid/" + generated.fileId + ")"
  assert.deepEqual(media([], { text }), [])
  assert.deepEqual(media([], { attachments: undefined }), [])
  const source = fixture([])
  delete source.copy.attachments
  assert.deepEqual(assistantMedia(source.item, source.page), [])
  for (const files of [null, false, {}, [null], Array(1), [[image]], [{ attachment: image }]])
    assert.equal(media(files), undefined)

  for (const change of [
    { rawOutput: { attachment: generated } },
    { generatedImage: { savedPath: "/tmp/file.png" } },
    { path: "/tmp/file.png" },
    { toolImages: [image] }
  ]) {
    assert.equal(media([], change), undefined)
    assert.equal(media([generated], change), undefined)
  }
})

test("only UUID uploads and exact generated image IDs are accepted", () => {
  const { fileId } = generated
  for (const bad of [
    fileId.slice(0, -1),
    fileId + "0",
    fileId.slice(0, -1) + "F",
    fileId.replace("generated", "Generated"),
    "generated-" + "g".repeat(64),
    "tool-image-" + "f".repeat(64),
    fileId + "?preview=1",
    "../" + image.fileId,
    "file:///tmp/file.png",
    image.fileId.toUpperCase(),
    image.fileId.replace("-4", "-1"),
    [fileId]
  ])
    assert.equal(media([{ ...generated, fileId: bad }]), undefined, String(bad))
  assert.equal(media([{ ...notes, fileId }]), undefined)
})

test("metadata is checked even when the entire conversation agrees", () => {
  for (const change of [
    { path: "/private/image.png" },
    { url: "https://example.invalid/file" },
    { preview: messageId },
    { _meta: { hidden: true } },
    { parentToolCallId: "child" },
    { name: "a/b.png" },
    { name: "C:\\secret.png" },
    { name: "\u202e.png" },
    { name: "\u200b" },
    { name: "\ud800" },
    { name: "a\nb.png" },
    { name: "&lt;codevisor-internal>" },
    { name: "ü".repeat(128) },
    { kind: "file" },
    { mimeType: "text/plain" },
    { mimeType: "IMAGE/png" },
    { mimeType: "image/png; charset=utf-8" },
    { mimeType: "image/" },
    { sizeBytes: "812" },
    { sizeBytes: 1.25 },
    { sizeBytes: -1 },
    { sizeBytes: maxBytes + 1 }
  ]) {
    for (const ref of [image, generated])
      assert.equal(media([notes, { ...ref, ...change }]), undefined, JSON.stringify(change))
  }
})

test("ten unique attachments may share a name, with inclusive byte limits", () => {
  const files = Array.from({ length: 10 }, (_, index) => ({
    ...generated,
    fileId: generated.fileId.slice(0, -1) + index,
    name: "ü".repeat(127) + "a",
    sizeBytes: maxBytes
  }))
  assert.deepEqual(media(files), files)
  assert.equal(media([...files, notes]), undefined)
  for (const file of [image, generated]) {
    assert.equal(media([file, { ...file, name: "copy.png" }]), undefined)
  }
})

test("only settled top-level assistant rows on public pages can own media", () => {
  for (const change of [
    { role: "user" },
    { role: "tool" },
    { isGenerating: true },
    { isGenerating: undefined },
    { phase: "analysis" },
    { phase: "commentary" },
    { revision: -1 },
    { sequence: 1.5 },
    { sessionId: "another" },
    { origin: "event" },
    { sentByAgentId: "other" },
    { initiatedBy: "agent" },
    { parentToolCallId: "child" },
    { codevisorSubagent: {} },
    { text: "<codevis" },
    { text: "&lt;code**visor-event>" },
    { textResource: { entryKey: "message:child:m", itemId: messageId, fields: [] } }
  ])
    assert.equal(media([image], change), undefined, JSON.stringify(change))

  for (const field of ["item", "page", "copy", "session"]) {
    for (const restriction of [
      { hidden: true },
      { visibility: "private" },
      { audience: ["assistant"] },
      { metadata: { parentToolCallId: "child" } },
      { _meta: { codevisorSubagent: {} } },
      { meta: { private: true } }
    ]) {
      const source = fixture()
      const target = field === "session" ? source.page.session : source[field]
      Object.assign(target, restriction)
      assert.equal(assistantMedia(source.item, source.page), undefined, field)
    }
  }
})

test("the server item and optional conversation copy must be unique and agree on every file", () => {
  const { item, page, copy } = fixture([generated, notes])
  assert.equal(assistantMedia({ ...item, attachments: [image] }, page), undefined)
  for (const change of [
    { id: image.fileId },
    { role: "user" },
    { createdAt: "2026-04-01T00:00:00Z" },
    { text: "Changed" },
    { isGenerating: true },
    { messageId: "other" },
    { attachments: undefined },
    { attachments: [generated] },
    { attachments: [notes, generated] },
    { attachments: [generated, { ...notes, sizeBytes: notes.sizeBytes + 1 }] }
  ])
    assert.equal(
      assistantMedia(item, { ...page, conversation: [{ ...copy, ...change }] }),
      undefined
    )

  for (const conversation of [null, [], [copy, copy]])
    assert.equal(assistantMedia(item, { ...page, conversation }), undefined)
  const alias = { ...item, id: item.id.toUpperCase(), hidden: true }
  assert.equal(
    assistantMedia(item, { ...page, items: [item, alias], conversation: undefined }),
    undefined
  )
  const items = [item, { ...item, id: image.fileId }]
  assert.equal(assistantMedia(item, { ...page, items, conversation: [copy, alias] }), undefined)
})

function projected(item) {
  const files = item.attachments.map(({ fileId: id, name, kind }) => ({
    id,
    name,
    image: kind === "image"
  }))
  return { user: item.role === "user", text: item.text, message: item.id, files }
}

function registry(source) {
  const { expected, page, item } = source
  const calls = []
  const pictures = new ChatPictures({
    verify: () => true,
    inspect(tab, locator) {
      calls.push({ tab, locator })
      return structuredClone(page)
    },
    download(fileId) {
      calls.push({ fileId })
      return new Response(bytes, {
        headers: { "Content-Type": gif.mimeType, "Content-Length": String(bytes.length) }
      })
    }
  })

  function offer(line = projected(item), fields = {}) {
    const reply = { route: expected.id, ok: true, lines: [line], ...fields }
    pictures.offer(expected, page, reply)
    return reply
  }
  return { pictures, calls, offer }
}

test("an attachment-only assistant row gets opaque handles for supported images only", () => {
  const svg = { ...image, mimeType: "image/svg+xml", name: "fern.svg" }
  const source = fixture([notes, generated, svg])
  const before = structuredClone(source.page)
  const { calls, offer } = registry(source)
  const reply = offer()
  const [file, picture, vector] = reply.lines[0].files

  assert.match(picture.preview, pictureKey)
  assert.equal(file.preview, undefined)
  assert.equal(vector.preview, undefined)
  assert.deepEqual([...thumbnailTokens(reply)], [picture.preview])
  assert.equal(offer().lines[0].files[1].preview, picture.preview)
  assert.deepEqual(source.page, before)
  assert.deepEqual(calls, [])
})

test("assistant handles cannot authorize a user file with the same message, revision and ID", async () => {
  const source = fixture([gif], { text: "Diagram" })
  const { offer, pictures, calls } = registry(source)
  const assistant = offer().lines[0].files[0].preview
  assert.match(assistant, pictureKey)

  source.item.role = "user"
  mirrorTranscript(source.page)
  await assert.rejects(pictures.read(assistant), unavailable)
  await assert.rejects(pictures.thumbnail(assistant), unavailable)
  const inspection = { tab: source.expected, locator: undefined }
  assert.deepEqual(calls, [inspection, inspection])

  const user = offer().lines[0].files[0].preview
  assert.match(user, pictureKey)
  assert.notEqual(user, assistant)
  await assert.rejects(pictures.read(assistant), unavailable)
  assert.deepEqual(await pictures.read(user), bytes)
  assert.deepEqual(await pictures.thumbnail(user), {
    width: 1,
    height: 1,
    pixels: Buffer.from([255, 255, 255, 255])
  })
  const request = { fileId: gif.fileId }
  assert.deepEqual(calls, [inspection, inspection, inspection, request, inspection, request])
})

test("a forged projection cannot register an assistant image or route it as a user upload", () => {
  const source = fixture([generated, image])
  const { offer } = registry(source)
  const line = projected(source.item)
  const [first, second] = line.files
  for (const change of [
    { streaming: true },
    { isGenerating: true },
    { notice: true },
    { hidden: true },
    { message: messageId.toUpperCase() },
    { user: true },
    { user: undefined },
    { files: [first] },
    { files: [first, first] },
    { files: [second, first] },
    { files: [first, { ...second, name: "changed.png" }] },
    { files: [first, { ...second, image: false }] },
    { files: [first, { ...second, mimeType: "image/gif" }] }
  ]) {
    const [offered] = offer(structuredClone({ ...line, ...change })).lines
    assert.ok(
      offered.files.every((file) => file.preview === undefined),
      JSON.stringify(change)
    )
  }

  source.item.role = "user"
  mirrorTranscript(source.page)
  assert.equal(offer().lines[0].files[0].preview, undefined)
  assert.equal(offer(line).lines[0].files[0].preview, undefined)
})

test("assistant handles require the selected live chat to match the source", () => {
  const source = fixture()
  const { offer } = registry(source)
  for (const fields of [{ archived: true }, { bot_scope: "bot" }, { waiting: true }])
    assert.equal(offer(undefined, fields).lines[0].files[0].preview, undefined)

  source.page.session.serverId = "other"
  assert.equal(offer().lines[0].files[0].preview, undefined)
})

test("an assistant original must match both the download headers and the file signature", async () => {
  const [ref] = media([{ ...gif, fileId: generated.fileId }])
  const headers = {
    "Content-Length": String(bytes.length),
    "Content-Type": "image/gif",
    "Content-Disposition": "inline; filename*=UTF-8''pixel.gif"
  }
  const identity = { ...ref, role: "assistant" }
  const read = (body, change) =>
    originalBytes(new Response(body, { headers: { ...headers, ...change } }), identity, () => {})
  assert.deepEqual(await read(bytes), bytes)
  await assert.rejects(read(bytes, { "Content-Type": "image/png" }), unavailable)
  await assert.rejects(
    read(bytes, { "Content-Disposition": "inline; filename*=UTF-8''other.gif" }),
    unavailable
  )
  const wrongType = Buffer.from(bytes)
  wrongType.write("89504e470d0a1a0a", "hex")
  await assert.rejects(read(wrongType), unavailable)
})

test("assistant preview changes or loss of the mirror agreement retire prior handles", async () => {
  const source = fixture()
  const { offer, calls, pictures } = registry(source)
  const original = offer().lines[0].files[0].preview
  assert.match(original, pictureKey)
  source.item.revision++
  const revised = offer().lines[0].files[0].preview
  assert.match(revised, pictureKey)
  assert.notEqual(revised, original)

  source.copy.attachments[0].sizeBytes++
  assert.equal(offer().lines[0].files[0].preview, undefined)
  for (const token of [original, revised, generated.fileId, messageId]) {
    await assert.rejects(pictures.read(token), unavailable)
    await assert.rejects(pictures.thumbnail(token), unavailable)
  }
  assert.deepEqual(calls, [])
})

test("history binds assistant handles to the precise item and retires a changed source", async () => {
  const source = fixture()
  const { expected, item, page } = source
  delete page.conversation
  const { offer, pictures, calls } = registry(source)
  const history = { history_key: "earlier", history_first: item.sequence, cursor: page.eventCursor }
  const line = { ...projected(item), position: item.sequence }
  const misplaced = offer({ ...line, position: item.sequence + 1 }, history)
  assert.equal(misplaced.lines[0].files[0].preview, undefined)
  const key = offer(line, history).lines[0].files[0].preview
  assert.match(key, pictureKey)

  item.sequence++
  await assert.rejects(pictures.thumbnail(key), unavailable)
  await assert.rejects(pictures.read(key), unavailable)
  assert.deepEqual(calls, [
    { tab: expected, locator: { id: messageId, sequence: line.position, historyKey: "earlier" } }
  ])
})

test("large assistant images keep lightbox handles without triggering automatic reads", async () => {
  const source = fixture([{ ...generated, sizeBytes: 32 * 1024 * 1024 }])
  const { offer, pictures, calls } = registry(source)
  const key = offer().lines[0].files[0].preview
  assert.match(key, pictureKey)
  await assert.rejects(pictures.thumbnail(key), unavailable)
  assert.deepEqual(calls, [])

  source.item.attachments[0].sizeBytes++
  mirrorTranscript(source.page)
  assert.equal(offer().lines[0].files[0].preview, undefined)
})

test("assistant and user thumbnails share eight newest distinct previews on a local chat", () => {
  const previews = Array.from({ length: 10 }, (_, i) => messageId.slice(0, -1) + i)
  const files = previews.map((preview) => ({ image: true, preview }))
  const user = { user: true, files: files.slice(0, 8) }
  const assistant = { user: false, message: messageId, files: [files[8], files[8]] }
  const newer = { ...assistant, message: image.fileId, files: [files[9]] }
  const page = { ok: true, route: "session", lines: [user, assistant, newer] }
  assert.deepEqual([...thumbnailTokens(page)], previews.slice(2).toReversed())

  for (const change of [
    { message: undefined },
    { message: "bot" },
    { streaming: true },
    { notice: true },
    { private: true }
  ]) {
    const lines = [user, { ...assistant, ...change }]
    assert.deepEqual([...thumbnailTokens({ ...page, lines })], previews.slice(0, 8).toReversed())
  }
  assert.equal(thumbnailTokens({ ...page, archived: true }).size, 0)
  assert.equal(thumbnailTokens({ ...page, bot_scope: "bot" }).size, 0)
})
