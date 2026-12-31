import assert from "node:assert/strict"
import { hash } from "node:crypto"
import { test } from "node:test"

import { ChatPictures } from "./chat-pictures.mjs"
import { feedMedia } from "./feed-media.mjs"
import { videoReader } from "./media-video.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { fileIds } from "./prompt-fixture.mjs"

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const mp4 = Buffer.from("000000106674797069736f6d00000000000000096d64617401", "hex")
const image = {
  fileId: fileIds[0],
  name: "garden.png",
  mimeType: "image/png",
  sizeBytes: png.length,
  sha256: hash("sha256", png)
}
const video = {
  fileId: fileIds[1],
  name: "tour.mp4",
  mimeType: "video/mp4",
  sizeBytes: mp4.length,
  sha256: hash("sha256", mp4)
}
const user = { kind: "user", handle: "user", name: "You" }
const root = {
  id: "garden",
  rootId: "garden",
  machineId: "mac",
  author: user,
  text: "Any updates?",
  media: [],
  mentions: [],
  likes: [],
  createdAt: "2026-10-18T09:00:01.000Z"
}
const reply = {
  ...root,
  id: "update",
  replyToId: root.id,
  machineId: "studio",
  author: { kind: "agent", handle: "fern", name: "Fern", machineId: "studio", agentId: "chat" },
  text: "Here's a tour.",
  media: [image, video],
  createdAt: "2026-10-18T09:10:01.000Z"
}

function thread(post = reply) {
  return { rootId: root.id, bumpedAt: post.createdAt, posts: [root, post] }
}

function fixture() {
  const state = { enabled: true, thread: thread(), reads: [] }
  const media = feedMedia(async (path) => {
    state.reads.push(path)
    if (path === "feature-flags") {
      return { flags: [{ id: "feed", title: "Feed", description: "", enabled: state.enabled }] }
    }
    if (path !== "feed/posts/update") throw new Error("Unexpected path " + path)
    state.onRead?.()
    return state.thread
  })
  const files = media.offer([root, reply])
  const [photo, clip] = files.get(reply.id)
  return { state, media, files, photo, clip }
}

function response(file, bytes) {
  return new Response(bytes, {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Length": String(file.sizeBytes),
      "Content-Disposition": "inline; filename*=UTF-8''" + encodeURIComponent(file.name)
    }
  })
}

test("the visible view exposes ordered chat files and keeps upload metadata private", () => {
  const { state, media, files, photo, clip } = fixture()
  assert.deepEqual(state.reads, [])
  assert.deepEqual(files.get(root.id), [])
  assert.match(photo.preview, pictureKey)
  assert.match(clip.preview, pictureKey)
  assert.notEqual(photo.preview, clip.preview)
  for (const id of fileIds) {
    assert.equal(JSON.stringify([...files]).includes(id), false)
    assert.equal(media.lookup(id), undefined)
  }
  assert.deepEqual(photo, { id: "file-0", name: image.name, image: true, preview: photo.preview })
  assert.deepEqual(clip, {
    id: "file-1",
    name: video.name,
    image: false,
    preview: clip.preview,
    video_format: 1,
    video_size: mp4.length
  })
  const { identity } = media.lookup(photo.preview, true)
  assert.deepEqual(identity, { ...image, kind: "image" })
  assert.ok(Object.isFrozen(identity))
  assert.equal(media.lookup(clip.preview, true), undefined)
})

test("filenames cannot expose upload IDs even when they refer to another attachment", () => {
  const { media } = fixture()
  const name = video.fileId.toUpperCase() + "-" + image.fileId + ".png"
  const [file] = media.offer([{ ...reply, media: [{ ...image, name }, video] }]).get(reply.id)
  assert.equal(file.name, "Attachment")
  assert.equal(media.lookup(file.preview).identity.name, name)
})

test("ChatPictures reads the original, thumbnail and movie through the same feed tokens", async () => {
  const { media, photo, clip } = fixture()
  const pictures = new ChatPictures({
    botMedia: media,
    verify: () => true,
    download: (id) => {
      assert.equal(id, image.fileId)
      return response(image, png)
    }
  })
  assert.deepEqual(await pictures.read(photo.preview), png)
  const { width, height } = await pictures.thumbnail(photo.preview)
  assert.deepEqual([width, height], [1, 1])

  const reader = videoReader({
    verify: (token) => pictures.video(token),
    download: (id) => {
      assert.equal(id, video.fileId)
      return response(video, mp4)
    }
  })
  assert.deepEqual(await reader.read(clip.preview, 0), mp4)
})

test("likes and post order preserve handles while removal, metadata changes and clear revoke them", async () => {
  const { media, state, photo, clip } = fixture()
  const handle = media.lookup(photo.preview)
  const liked = structuredClone({ ...reply, likes: [user] })
  state.thread = thread(liked)
  const other = { ...root, media: [image] }
  const view = media.offer([liked, other])
  assert.deepEqual(view.get(reply.id), [photo, clip])
  const [copy] = view.get(root.id)
  assert.notEqual(copy.preview, photo.preview)
  assert.equal(await handle.verify(), true)

  view.get(reply.id)[0].name = "renamed"
  liked.media[0].sha256 = "0".repeat(64)
  assert.deepEqual(media.offer([reply]).get(reply.id), [photo, clip])
  assert.equal(media.lookup(copy.preview), undefined)
  const [changed] = media.offer([liked]).get(reply.id)
  assert.notEqual(changed.preview, photo.preview)
  assert.throws(handle.requireCurrent, /unavailable/)
  assert.equal(media.lookup(clip.preview), undefined)

  const retained = media.lookup(changed.preview)
  media.clear()
  assert.equal(media.lookup(changed.preview), undefined)
  await assert.rejects(retained.verify(), /unavailable/)
  assert.notEqual(media.offer([liked]).get(reply.id)[0].preview, changed.preview)
})

test("each verification reads the reply's thread again and rejects a changed or missing post", async () => {
  for (const change of [
    { machineId: "other", author: { ...reply.author, machineId: "other" } },
    { author: { ...reply.author, agentId: "other" } },
    { text: "Replaced" },
    { mentions: [user] },
    { media: [video, image] },
    { media: [image, { ...video, sha256: "b".repeat(64) }] },
    { media: [{ ...image, sizeBytes: image.sizeBytes + 1 }, video] },
    { media: [{ ...image, fileId: "f83ba441-9b6b-4389-a46e-dcc7f4512fdd" }, video] },
    { id: "different" }
  ]) {
    const { media, state, photo, clip } = fixture()
    const handle = media.lookup(photo.preview)
    assert.equal(await handle.verify(), true)
    state.thread = thread({ ...reply, ...change })
    await assert.rejects(handle.verify(), /unavailable/)
    assert.equal(state.reads.filter((path) => path === "feed/posts/update").length, 2)
    assert.throws(handle.requireCurrent, /unavailable/)
    assert.equal(media.lookup(clip.preview), undefined)
  }
})

test("malformed threads and read failures revoke only the affected post", async () => {
  for (const result of [reply, { ...thread(), posts: [root, reply, reply] }, undefined]) {
    const { state, media, photo } = fixture()
    const other = media.offer([reply, { ...root, media: [image] }]).get(root.id)[0]
    state.thread = result
    if (!result)
      state.onRead = () => {
        throw new Error("Private server details")
      }
    await assert.rejects(media.lookup(photo.preview).verify(), {
      message: "Feed attachment unavailable"
    })
    assert.equal(media.lookup(photo.preview), undefined)
    assert.equal(media.lookup(other.preview).identity.fileId, image.fileId)
  }
})

test("disabled feed blocks post reads and revokes the whole view", async () => {
  const { media, state, photo } = fixture()
  const other = media.offer([reply, { ...root, media: [image] }]).get(root.id)[0]
  state.enabled = false
  await assert.rejects(media.lookup(photo.preview).verify(), /unavailable/)
  assert.deepEqual(state.reads, ["feature-flags"])
  assert.equal(media.lookup(other.preview), undefined)
})

test("a flag change while reading the thread prevents authorization", async () => {
  const { media, state, photo } = fixture()
  state.onRead = () => {
    state.enabled = false
  }
  await assert.rejects(media.lookup(photo.preview).verify(), /unavailable/)
  assert.equal(media.lookup(photo.preview), undefined)
})

test("ChatPictures discards bytes when the flag changes during download", async () => {
  const { media, state, photo } = fixture()
  const pictures = new ChatPictures({
    botMedia: media,
    verify: () => true,
    download() {
      state.enabled = false
      return response(image, png)
    }
  })
  await assert.rejects(pictures.read(photo.preview), /Image unavailable/)
  assert.equal(state.enabled, false)
  assert.equal(media.lookup(photo.preview), undefined)
})

test("an obsolete thread read cannot authorize or revoke a replacement view", async () => {
  for (const late of [thread(), undefined]) {
    const { media, state, photo } = fixture()
    const pending = Promise.withResolvers()
    const started = Promise.withResolvers()
    state.onRead = started.resolve
    state.thread = pending.promise
    const reading = media.lookup(photo.preview).verify()
    await started.promise
    media.offer([])
    const [replacement] = media.offer([reply]).get(reply.id)
    pending.resolve(late)
    await assert.rejects(reading, /unavailable/)
    state.thread = thread()
    assert.equal(await media.lookup(replacement.preview).verify(), true)
  }
})

test("invalid paths and ambiguous posts cannot leave a partial view", () => {
  const { media, state, photo } = fixture()
  assert.throws(() => media.offer([reply, { ...reply, id: "../files" }]))
  assert.equal(media.lookup(photo.preview), undefined)
  assert.throws(() => media.offer([reply, reply]))
  assert.throws(() => media.offer([{ ...reply, media: [{ ...image, fileId: "../file" }] }]))
  assert.deepEqual(state.reads, [])
})

test("unsupported uploads stay labels and large images only open as originals", () => {
  const { media } = fixture()
  for (const change of [
    { fileId: "unverified" },
    { mimeType: "image/svg+xml" },
    { sizeBytes: 32 * 1024 * 1024 + 1 }
  ]) {
    const post = { ...reply, media: [{ ...image, ...change }] }
    assert.deepEqual(media.offer([post]).get(reply.id), [
      { id: "file-0", name: image.name, image: false }
    ])
  }

  const large = { ...image, sizeBytes: 4 * 1024 * 1024 + 1 }
  const [file] = media.offer([{ ...reply, media: [large] }]).get(reply.id)
  assert.equal(media.lookup(file.preview, true), undefined)
  assert.equal(media.lookup(file.preview).identity.sizeBytes, large.sizeBytes)
})

function differentBytes(file, original) {
  const bytes = Buffer.from(original)
  bytes[bytes.length - 1] ^= 1
  return response(file, bytes)
}

test("Feed rejects different image and movie bytes with the advertised lengths and types", async () => {
  const { media, photo, clip } = fixture()
  const pictures = new ChatPictures({
    botMedia: media,
    verify: () => true,
    download: () => differentBytes(image, png)
  })
  await assert.rejects(pictures.read(photo.preview))
  const reader = videoReader({
    verify: (token) => pictures.video(token),
    download: () => differentBytes(video, mp4)
  })
  await assert.rejects(reader.read(clip.preview, 0))
})
