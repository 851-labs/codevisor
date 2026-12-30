import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { chat, messageId, mirrorTranscript } from "./delivery-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { thumbnailTokens } from "./transcript-thumbnails.mjs"

const bytes = Buffer.from(
  "47494638396101000100800000ffffff0000002c00000000010001000002024401003b",
  "hex"
)
const picture = {
  name: "Aurora.gif",
  mimeType: "image/gif",
  sizeBytes: bytes.length,
  fileId: "generated-" + "abc01234".repeat(8),
  kind: "image"
}
const note = attachments[1]
const base = "https://attachments.codevisor.invalid/"
const image = `![Design](${base}${picture.fileId}?name=forged.png)`
const report = `[Download **notes**](${base}${note.fileId})`

function fixture(text = "", files = [picture]) {
  const { expected, detail: page } = chat()
  const item = {
    ...page.items[1],
    id: messageId,
    hasDetails: true,
    text,
    attachments: structuredClone(files)
  }
  page.items = [item]
  mirrorTranscript(page)
  page.conversation = structuredClone(page.conversation)
  const downloads = []
  const pictures = new ChatPictures({
    verify: () => true,
    inspect(tab, locator) {
      assert.deepEqual(tab, expected)
      if (locator) assert.equal(locator.id, messageId)
      return page
    },
    download(id) {
      downloads.push(id)
      return new Response(bytes, {
        headers: { "Content-Type": picture.mimeType, "Content-Length": String(bytes.length) }
      })
    }
  })
  function render(history = false) {
    const reply = conversation(expected, page, { positions: history })
    if (history) Object.assign(reply, { history_key: "visible", cursor: page.eventCursor })
    pictures.offer(expected, page, reply)
    return reply
  }
  return { page, item, pictures, downloads, render }
}

test("a generated image displays once in a settled answer without duplicate Markdown or query metadata", async () => {
  const f = fixture("Coastal palette\n\n" + image + "\n\n" + report, [picture, note])
  const reply = f.render()
  assert.equal(reply.lines.length, 1)
  const [line] = reply.lines
  assert.equal(line.assistant_files, true)
  assert.equal(line.text, "Coastal palette\n\n\n\nDownload **notes**")
  const token = line.files[0].preview
  assert.match(token, pictureKey)
  assert.deepEqual(line.files, [
    { name: picture.name, id: picture.fileId, image: true, preview: token },
    { name: note.name, id: note.fileId, image: false }
  ])
  assert.deepEqual([...thumbnailTokens(reply)], [token])
  assert.deepEqual(f.downloads, [])
  const preview = await f.pictures.thumbnail(token)
  assert.deepEqual([preview.width, preview.height, preview.pixels.length], [1, 1, 4])
  assert.deepEqual(await f.pictures.read(token), bytes)
  assert.deepEqual(f.downloads, [picture.fileId, picture.fileId])
})

test("a file-only assistant reply stays visible through history and a changed revision retires the preview", async () => {
  for (const text of ["", image]) {
    const f = fixture(text)
    const reply = f.render(true)
    const [line] = reply.lines
    assert.equal(line.text, "")
    assert.equal(line.message, messageId)
    const token = line.files[0].preview
    assert.deepEqual(await f.pictures.read(token), bytes)
    f.item.revision++
    await assert.rejects(f.pictures.read(token), { message: "Image unavailable" })
    assert.deepEqual(f.downloads, [picture.fileId])
    const fresh = f.render(true).lines[0].files[0].preview
    assert.notEqual(fresh, token)
    await assert.rejects(f.pictures.thumbnail(token))
    assert.deepEqual(await f.pictures.read(fresh), bytes)
  }
})

test("unverified images never receive live handles or trigger downloads", () => {
  for (const change of [
    (f) => {
      f.item.isGenerating = true
      mirrorTranscript(f.page)
    },
    (f) => {
      f.item.visibility = "private"
    },
    (f) => {
      f.page.conversation[0].attachments[0].name = "Other.gif"
    },
    (f) => {
      f.item.attachments.push({ ...picture })
      mirrorTranscript(f.page)
    },
    (f) => {
      f.item.attachments[0].path = "/tmp/file"
      mirrorTranscript(f.page)
    },
    (f) => {
      f.item.id = "invalid"
      mirrorTranscript(f.page)
    }
  ]) {
    const f = fixture()
    change(f)
    assert.deepEqual(f.render().lines, [])
    assert.deepEqual(f.downloads, [])
  }
})

test("image markup cannot hide a private suffix or assemble hidden content after projection", () => {
  for (const text of [
    image + "<codevisor-private>secret</codevisor-private>",
    "<code" + image + "visor-private>secret"
  ]) {
    assert.deepEqual(fixture(text).render().lines, [])
  }
})

test("a reference in code stays literal while its independently verified file remains available", () => {
  const f = fixture("~~~md\n" + image + "\n~~~")
  const [line] = f.render().lines
  assert.equal(line.text, f.item.text)
  assert.match(line.files[0].preview, pictureKey)
})
