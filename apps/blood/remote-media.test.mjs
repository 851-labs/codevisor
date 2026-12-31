import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { mirrorTranscript } from "./delivery-fixture.mjs"
import { relayLibraries } from "./mac/relay-fixture.mjs"
import { chatPictures } from "./picture-sources.mjs"
import { opening } from "./reader.mjs"
import { remoteFixture } from "./remote-chat-fixture.mjs"
import { examplePhotos } from "./remote-gallery-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

const lib = await relayLibraries()
const mac = { skip: process.platform === "win32", timeout: 60000 }
const choice = { harness: "codex", model: "large", project: "project" }
const prompt = { ...choice, effort: "high", text: "Send the preview.", retry: false, files: [] }
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const mp4 = Buffer.from("000000106674797069736f6d00000000000000096d64617401", "hex")
const fileId = randomUUID()
const photo = {
  fileId,
  kind: "image",
  name: "Plant.png",
  mimeType: "image/png",
  sizeBytes: png.length
}

function unavailable() {
  throw new Error("Unexpected local attachment.")
}

function gallery(t) {
  const controller = new AbortController()
  const pictures = chatPictures(1, controller.signal, unavailable, unavailable, {
    context: {},
    get: unavailable
  })
  t.after(async () => {
    controller.abort()
    await pictures.close()
  })
  return pictures
}

async function workspace(t, pictures, attachment, content, opts = {}) {
  const calls = []
  const f = await remoteFixture(lib, {
    git: true,
    echo: true,
    assets: { pictures: pictures.remote },
    async file(id) {
      calls.push(id)
      const resource = { type: attachment.mimeType, bytes: content }
      return opts.change ? opts.change(resource, f, id) : resource
    }
  })
  const room = await f.connect()
  t.after(room.close)
  await room.open("@models-refresh")
  for (const route of ["@models", "@parameters:" + JSON.stringify(choice)]) {
    for (let i = 0; i <= 100; i++) {
      const reply = await room.open(route)
      assert.equal(reply.ok, true)
      if (!reply.waiting) break
      assert.ok(i < 100)
      await setImmediate()
    }
  }
  const result = await opening(
    "@launch:" + JSON.stringify({ ...prompt, ticket: room.snapshot().launch }),
    room.callbacks.start
  )
  assert.equal(result.delivery, "accepted")
  const item = f.data.page.items[0]
  item.id = randomUUID()
  item.attachments = [attachment]
  mirrorTranscript(f.data.page)
  const page = await room.open(result.workspace.home.id)
  const chip = page.lines.find((line) => line.message === item.id)?.files?.[0]
  assert.ok(chip)
  return { ...f, room, chip, calls, item }
}

test(
  "the remote original is read over the authenticated room without opening a local file",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const f = await workspace(t, pictures, photo, png)
    assert.ok(f.chip.preview)
    assert.deepEqual(await pictures.callbacks.original(f.chip.preview), png)
    assert.deepEqual(f.calls, [fileId])
    assert.deepEqual(f.pair.errors, [])
    f.room.close()
    await assert.rejects(pictures.callbacks.original(f.chip.preview))
    assert.deepEqual(f.calls, [fileId])
  }
)

test(
  "matching file IDs in different rooms retain distinct previews and cannot fall through",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const first = await workspace(t, pictures, photo, png)
    const bytes = Buffer.concat([png, Buffer.from("2")])
    const second = await workspace(t, pictures, { ...photo, sizeBytes: bytes.length }, bytes)
    assert.notEqual(first.chip.preview, second.chip.preview)
    assert.deepEqual(await pictures.callbacks.original(second.chip.preview), bytes)
    assert.deepEqual(first.calls, [])
    assert.deepEqual(await pictures.callbacks.original(first.chip.preview), png)
    assert.deepEqual(second.calls, [fileId])
    first.room.close()
    await assert.rejects(pictures.callbacks.original(first.chip.preview))
    assert.deepEqual(await pictures.callbacks.original(second.chip.preview), bytes)
  }
)

function request(key, action, ticket = "") {
  return "@chat-file:" + JSON.stringify({ key, action, ticket, path: "" })
}

test(
  "remote text attachments use the existing isolated preview and cleanup flow",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const bytes = Buffer.from("A drawing and a few notes.\n")
    const file = {
      fileId,
      kind: "file",
      name: "Notes.txt",
      mimeType: "text/plain",
      sizeBytes: bytes.length
    }
    const f = await workspace(t, pictures, file, bytes)
    const { chatFile } = pictures.callbacks
    const key = f.chip.transfer
    assert.ok(key)
    let reply = await chatFile(request(key, "preview"))
    const deadline = AbortSignal.timeout(15000)
    while (reply.waiting) {
      await setImmediate(undefined, { signal: deadline })
      reply = await chatFile(request(key, "poll", reply.ticket))
    }
    assert.equal(reply.ok, true)
    assert.deepEqual(await readFile(reply.preview_file), bytes)
    assert.deepEqual(f.calls, [fileId])
    assert.equal((await chatFile(request(key, "release", reply.ticket))).ok, true)
    await assert.rejects(readFile(reply.preview_file), { code: "ENOENT" })
  }
)

test(
  "video playback drains the selected remote transfer with no local activity",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const file = {
      fileId,
      kind: "file",
      name: "Plant.mp4",
      mimeType: "video/mp4",
      sizeBytes: mp4.length
    }
    const f = await workspace(t, pictures, file, mp4)
    assert.equal(f.chip.video_format, 1)
    const channel = pictures.callbacks.video
    const key = f.chip.preview
    const deadline = AbortSignal.timeout(15000)
    let bytes
    while (!bytes) {
      bytes = channel.poll("video", key, 0)
      await setImmediate(undefined, { signal: deadline })
    }
    assert.deepEqual(Buffer.from(bytes), mp4)
    assert.deepEqual(f.calls, [fileId])
    channel.close()
  }
)

test("remote file reads refuse a changed machine or superseded chat attachment", mac, async (t) => {
  const pictures = gallery(t)
  const f = await workspace(t, pictures, photo, png)
  f.item.attachments = [{ ...photo, name: "Later.png" }]
  mirrorTranscript(f.data.page)
  await assert.rejects(pictures.callbacks.original(f.chip.preview))
  assert.deepEqual(f.calls, [])
  const other = await workspace(t, pictures, photo, png)
  other.account.userId = "different"
  await assert.rejects(pictures.callbacks.original(other.chip.preview))
  assert.deepEqual(other.calls, [])
})

test(
  "failed, truncated, oversized, renamed or mistyped remote images are rejected",
  mac,
  async (t) => {
    const pictures = gallery(t)
    for (const changes of [
      { status: 404 },
      { bytes: png.subarray(1) },
      { bytes: Buffer.concat([png, png]) },
      {
        headers: [
          ["content-type", "image/png"],
          ["content-disposition", "inline; filename*=UTF-8''Palm.png"]
        ]
      },
      { type: "image/jpeg" }
    ]) {
      const f = await workspace(t, pictures, photo, png, { change: (r) => ({ ...r, ...changes }) })
      await assert.rejects(pictures.callbacks.original(f.chip.preview))
      assert.deepEqual(f.calls, [fileId])
      f.room.close()
    }
  }
)

test("a change of account or chat during a transfer prevents opening the file", mac, async (t) => {
  const pictures = gallery(t)
  for (const source of ["account", "chat"]) {
    const f = await workspace(t, pictures, photo, png, {
      change: (resource, fixture) => {
        if (source === "account") fixture.account.userId = "other"
        else {
          fixture.data.page.items[0].attachments = []
          mirrorTranscript(fixture.data.page)
        }
        return resource
      }
    })
    await assert.rejects(pictures.callbacks.original(f.chip.preview))
    assert.deepEqual(f.calls, [fileId])
  }
})

test("only an exact file identifier may start an attachment download", () => {
  for (const id of ["", "x/y", "..", "%3F", "x?preview=1", "x#", "a".repeat(129)]) {
    assert.equal(remoteRoute("files/" + id, "GET"), false)
  }
  assert.equal(remoteRoute("files/" + fileId, "GET"), true)
  assert.equal(remoteRoute("files/" + fileId, "POST"), false)
})

async function mediaPage(room, route) {
  let reply = await room.open(route)
  const signal = AbortSignal.timeout(15000)
  while (reply.waiting) {
    await setImmediate(undefined, { signal })
    reply = await room.open("@media-page:" + reply.media_poll)
  }
  return reply
}

async function shelf(t, pictures, bytes = png) {
  const file = { ...photo, sizeBytes: bytes.length }
  const movie = {
    fileId: randomUUID(),
    kind: "file",
    name: "Path.mp4",
    mimeType: "video/mp4",
    sizeBytes: mp4.length
  }
  const change = {}
  const f = await workspace(t, pictures, file, bytes, {
    change(resource, _, id) {
      if (id.endsWith("?preview=1")) return change.poster?.() ?? { type: "image/png", bytes: png }
      if (id === movie.fileId) return { type: movie.mimeType, bytes: mp4 }
      return change.file?.() ?? resource
    }
  })
  const items = examplePhotos(f.data, file, movie)
  const read = (route) => mediaPage(f.room, route)
  const route = "media:" + f.room.snapshot().workspaces[0].home.folder
  const page = await read(route)
  assert.equal(page.entries?.length, 1, JSON.stringify(page))
  t.after(() => assert.deepEqual(f.pair.errors, []))
  return { ...f, ...items, change, file, movie, route, read, page, key: page.entries[0].id }
}

test(
  "the connected Media inspector handles previews, full resolution, pagination and video",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const f = await shelf(t, pictures)
    const { key, page, read } = f
    assert.equal(page.entries[0].title, photo.name)
    assert.equal(page.entries[0].media_full, true)
    for (const field of [fileId, f.data.session.id, f.item.id, f.first.nextBefore])
      assert.ok(!JSON.stringify(page).includes(field))
    const ready = await read("@media-tile:" + key)
    assert.equal(ready.media_ready, key, JSON.stringify(ready))
    assert.equal((await pictures.callbacks.thumbnail(key)).width, 1)
    assert.deepEqual(f.calls, [fileId + "?preview=1"])
    assert.deepEqual(await pictures.callbacks.original(key), png)
    assert.equal((await pictures.callbacks.picture(key)).width, 1)
    const next = await read("@media-more:" + page.media_next)
    const [video] = next.entries
    assert.equal(video.kind, "video")
    assert.equal(video.media_duration, 17)
    assert.equal((await read("@media-tile:" + video.id)).media_ready, video.id)
    assert.equal((await pictures.callbacks.thumbnail(video.id)).height, 1)
    await assert.rejects(pictures.callbacks.original(video.id))
    const channel = pictures.callbacks.video
    let data
    const signal = AbortSignal.timeout(15000)
    while (!data) {
      data = channel.poll("video", video.id, 0)
      await setImmediate(undefined, { signal })
    }
    assert.deepEqual(Buffer.from(data), mp4)
    assert.deepEqual(f.calls, [
      fileId + "?preview=1",
      fileId,
      fileId,
      f.movie.fileId + "?preview=1",
      f.movie.fileId
    ])
    channel.close()
  }
)

test(
  "workspace photos never alias chat pictures, a second machine or a replaced gallery",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const a = await shelf(t, pictures)
    const other = Buffer.concat([png, Buffer.of(0)])
    const b = await shelf(t, pictures, other)
    assert.notEqual(a.key, b.key)
    assert.notEqual(a.key, a.chip.preview)
    const { original } = pictures.callbacks
    assert.deepEqual(await original(a.key), png)
    assert.deepEqual(await original(b.key), other)
    const next = await b.read(b.route)
    await assert.rejects(original(b.key))
    b.room.close()
    await assert.rejects(original(next.entries[0].id))
    assert.deepEqual(await original(a.key), png)
  }
)

test(
  "archive or attachment replacement during a remote Media download withholds the result",
  mac,
  async (t) => {
    for (const change of [
      (f) => {
        f.data.nav.workspaces[0].isArchived = true
      },
      (f) => {
        f.item.revision++
      }
    ]) {
      const pictures = gallery(t)
      const f = await shelf(t, pictures)
      f.change.file = () => {
        change(f)
        return { type: "image/png", bytes: png }
      }
      await assert.rejects(pictures.callbacks.original(f.key))
      assert.deepEqual(f.calls, [fileId])
    }
  }
)

test(
  "a connected poster stream must be a bounded inline PNG even with no relay length header",
  mac,
  async (t) => {
    const pictures = gallery(t)
    const f = await shelf(t, pictures)
    for (const bad of [
      { type: "image/jpeg", bytes: png },
      { type: "image/png", bytes: Buffer.alloc(0) },
      { type: "image/png", bytes: Buffer.of(7) },
      { type: "image/png", bytes: Buffer.alloc(1024 * 1024 + 1) },
      {
        type: "image/png",
        bytes: png,
        headers: [
          ["content-type", "image/png"],
          ["content-disposition", "attachment"]
        ]
      },
      { type: "image/png", bytes: png, status: 404 }
    ]) {
      f.change.poster = () => bad
      const rejected = await f.read("@media-tile:" + f.key)
      assert.equal(rejected.ok, false, JSON.stringify(rejected))
      assert.equal(rejected.media_ready, undefined)
    }
    f.change.poster = undefined
    assert.equal((await f.read("@media-tile:" + f.key)).media_ready, f.key)
    assert.equal((await pictures.callbacks.thumbnail(f.key)).width, 1)
  }
)
