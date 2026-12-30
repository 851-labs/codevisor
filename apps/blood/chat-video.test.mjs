import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { ChatPictures } from "./chat-pictures.mjs"
import { conversation } from "./conversation.mjs"
import { chat, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { thumbnailTokens } from "./transcript-thumbnails.mjs"
import { videoResponse } from "./video-wire.mjs"
import { managedClient } from "./worktree.mjs"

const bytes = Buffer.from("000000146674797069736f6d0000000069736f6d0000000c6d64617400ff0a0d", "hex")
const clip = { ...attachments[1], name: "Surf.mp4", mimeType: "video/mp4", sizeBytes: bytes.length }
const path = "/v1/files/" + clip.fileId

function setClip(detail, role) {
  const item = detail.items.find((row) => row.role === role)
  Object.assign(item, { id: messageId, attachments: [{ ...clip }], text: "Watch this." })
  mirrorTranscript(detail)
  detail.conversation = structuredClone(detail.conversation)
  return item
}

async function poll(video, key) {
  const timeout = AbortSignal.timeout(5000)
  for (;;) {
    const [header, data] = videoResponse("@media-video:" + key + ":0", video)
    const length = header.readUInt32BE()
    if (length !== 0xffffffff) {
      assert.equal(data?.length ?? 0, length)
      return data
    }
    await setImmediate(undefined, { signal: timeout })
  }
}

for (const [mode, role] of [
  ["read-only", "assistant"],
  ["interactive", "user"]
]) {
  test(
    mode + " chat plays a " + role + " video once without a gallery request",
    { skip: process.platform === "win32" },
    async (t) => {
      const routes = {}
      const { home, requests, detail } = await managedServer(t, { routes })
      const item = setClip(detail, role)
      const headers = { "Content-Length": String(bytes.length), "Content-Type": "video/mp4" }
      routes["GET " + path] = () => ({ status: 200, bytes, headers })
      const client = await managedClient(home, mode)
      t.after(() => client.close())
      const page = await client.open(sessionId)
      const file = page.lines.find((line) => line.message === item.id).files[0]
      const { preview } = file
      assert.match(preview, pictureKey)
      assert.notEqual(preview, clip.fileId)
      assert.equal(file.video_format, 1)
      assert.equal(file.video_size, bytes.length)
      assert.deepEqual([...thumbnailTokens(page)], [])
      assert.equal(await poll(client.video, clip.fileId), undefined)
      await assert.rejects(client.thumbnail(preview))
      await assert.rejects(client.original(preview))
      assert.ok(!requests.includes("GET " + path))
      assert.deepEqual(await poll(client.video, preview), bytes)
      item.revision++
      assert.equal(await poll(client.video, preview), undefined)
      assert.deepEqual(
        requests.filter((s) => s.includes("/files/")),
        ["GET " + path]
      )
      assert.ok(requests.every((s) => s.startsWith("GET ") && !s.includes("/media?")))
    }
  )
}

test(
  "the final packet is withheld when the source changes during a transfer",
  { skip: process.platform === "win32" },
  async (t) => {
    const routes = {}
    const { home, detail, requests } = await managedServer(t, { routes })
    const item = setClip(detail, "assistant")
    routes["GET " + path] = () => {
      item.attachments[0].name = "Replacement.mp4"
      mirrorTranscript(detail)
      return {
        status: 200,
        bytes,
        headers: { "Content-Length": String(bytes.length), "Content-Type": "video/mp4" }
      }
    }
    const client = await managedClient(home, "read-only")
    t.after(() => client.close())
    const page = await client.open(sessionId)
    const { preview } = page.lines[1].files[0]
    assert.match(preview, pictureKey)
    assert.equal(await poll(client.video, preview), undefined)
    assert.deepEqual(
      requests.filter((s) => s.includes("/files/")),
      ["GET " + path]
    )
  }
)

function fixture(role = "user") {
  const { expected, detail } = chat()
  const item = setClip(detail, role)
  const other = detail.conversation.find((c) => c.id === item.id)
  const pictures = new ChatPictures({
    verify: () => true,
    inspect: () => detail,
    download: assert.fail
  })
  function offer() {
    const reply = conversation(expected, detail)
    pictures.offer(expected, detail, reply)
    return reply.lines.find((line) => line.message === item.id)?.files
  }
  return { detail, item, other, offer, pictures }
}

test("chat videos use a separate capability from markup, image copies and thumbnails", async () => {
  const f = fixture("assistant")
  f.item.attachments.push(attachments[0])
  f.other.attachments.push(attachments[0])
  const [video, photo] = f.offer()
  assert.deepEqual(
    [
      ...thumbnailTokens({
        ok: true,
        route: sessionId,
        lines: [{ user: true, files: [video, photo] }]
      })
    ],
    [photo.preview]
  )
  assert.notEqual(video.preview, photo.preview)
  assert.equal((await f.pictures.video(video.preview)).fileId, clip.fileId)
  await assert.rejects(f.pictures.video(photo.preview))
  await assert.rejects(f.pictures.markupSource(video.preview))
  await assert.rejects(f.pictures.read(video.preview))
  await assert.rejects(f.pictures.thumbnail(video.preview))
})

test("one handle follows a public unchanged clip and is revoked after a replacement", async () => {
  const f = fixture()
  const key = f.offer()[0].preview
  assert.match(key, pictureKey)
  assert.equal(f.offer()[0].preview, key)
  for (const [format, mimeType] of [
    [2, "video/quicktime"],
    [3, "video/x-m4v"]
  ]) {
    f.item.attachments[0].mimeType = mimeType
    f.other.attachments[0].mimeType = mimeType
    const current = f.offer()[0]
    assert.equal(current.video_format, format)
    assert.notEqual(current.preview, key)
    assert.equal((await f.pictures.video(current.preview)).mimeType, mimeType)
    await assert.rejects(f.pictures.video(key))
  }
})

test("a foreign session invalidates even a previously displayed video", async () => {
  for (const role of ["assistant", "user"]) {
    const f = fixture(role)
    const prior = f.offer()[0].preview
    f.item.sessionId = "foreign"
    assert.throws(f.offer, { message: "Chat identity changed" })
    await assert.rejects(f.pictures.video(prior))
  }
})

test("ambiguous, incomplete and hidden chat attachments do not issue video handles", async () => {
  for (const role of ["assistant", "user"]) {
    for (const change of [
      (f) => {
        f.detail.session.metadata = { private: true }
      },
      (f) => {
        f.detail.hidden = true
      },
      (f) => {
        f.other.attachments[0].name = "other.mp4"
      },
      (f) => {
        f.item.revision = -1
      },
      (f) => {
        f.item.private = true
      },
      (f) => {
        f.item.attachments[0].sizeBytes = 0
        f.other.attachments[0].sizeBytes = 0
      },
      (f) => {
        f.item.isGenerating = true
        f.other.isGenerating = true
      },
      (f) => {
        f.item.attachments[0].mimeType = "video/mpeg"
        f.other.attachments[0].mimeType = "video/mpeg"
      }
    ]) {
      const f = fixture(role)
      const prior = f.offer()[0].preview
      change(f)
      assert.equal(f.offer()?.[0]?.preview, undefined, String(change))
      await assert.rejects(f.pictures.video(prior))
    }
  }
})
