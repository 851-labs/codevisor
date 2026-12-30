import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { createdAt, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { pictureResponse } from "./picture-wire.mjs"
import { openRoute } from "./reader-routes.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { videoResponse } from "./video-wire.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const path = "GET /v1/workspaces/workspace/media?limit=60"
const itemId = "f6a1fb74-d234-402f-bfb9-cf45b073be63"
const image = {
  fileId: "2e05747f-e88e-4eac-867c-9a6e14f67b03",
  name: "Dawn.png",
  mimeType: "image/png",
  kind: "image",
  sizeBytes: pixel.length
}
const movie = {
  fileId: "db7112d7-751c-4cf3-8ceb-ea6f28a10a76",
  name: "Waterfall.mp4",
  mimeType: "video/mp4",
  kind: "file",
  sizeBytes: 5947320
}
const first = { sessionId, itemId, createdAt, source: "message", attachment: image }
const second = { ...first, attachment: movie, durationSeconds: 64.7 }
const cursor = "eyJsYXN0IjoxfQ"
const bytes = {
  status: 200,
  headers: { "Content-Type": "image/png", "Content-Length": String(pixel.length) },
  bytes: pixel
}
const url = "GET /v1/files/" + image.fileId

async function gallery(t, mode = "read-only") {
  const data = { media: [structuredClone(first)], nextBefore: cursor }
  const routes = {
    [path]: () => ({ status: 200, body: data }),
    [path + "&before=" + cursor]: () => ({ status: 200, body: { media: [first, second] } }),
    [url + "?preview=1"]: () => bytes,
    ["GET /v1/files/" + movie.fileId + "?preview=1"]: () => bytes,
    [url]: () => bytes
  }
  const server = await managedServer(t, { routes })
  const { detail } = server
  Object.assign(detail.items[0], { id: itemId, attachments: [image, movie] })
  mirrorTranscript(detail)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  const route = "media:" + client.snapshot.workspaces[0].home.folder
  const navigation = server.pages.get("/v1/navigation")
  t.after(() => assert.deepEqual(mutations(server), []))
  return { ...server, open, client, route, navigation, routes, data }
}

async function read({ open }, route) {
  let reply = await open(route)
  assert.equal(reply.route, route)
  const signal = AbortSignal.timeout(10000)
  while (reply.waiting) {
    assert.equal(reply.ok, true)
    const next = "@media-page:" + reply.media_poll
    assert.ok(openRoute(next))
    await setImmediate(undefined, { signal })
    reply = await open(next)
    assert.equal(reply.route, next)
  }
  return reply
}

for (const mode of ["interactive", "read-only"]) {
  test(
    "verified workspace photos and older video posters use private handles in " + mode,
    local,
    async (t) => {
      const server = await gallery(t, mode)
      const { client, route, open } = server
      const page = await read(server, route)
      assert.equal(page.ok, true)
      assert.equal(page.entries.length, 1)
      const [row] = page.entries
      assert.equal(row.media_tile, true)
      assert.equal(row.media_full, true)
      assert.equal(row.title, image.name)
      for (const field of [
        sessionId,
        itemId,
        image.fileId,
        cursor,
        "private prompt",
        "private-account"
      ])
        assert.ok(!JSON.stringify(page).includes(field))
      assert.equal((await open(page.route)).ok, false)
      const before = await pictureResponse(
        "@picture:thumbnail:" + row.id,
        undefined,
        client.picture,
        client.thumbnail
      )
      assert.deepEqual(before, [Buffer.alloc(4)])
      const tile = await read(server, "@media-tile:" + row.id)
      assert.equal(tile.media_ready, row.id)
      const packet = await pictureResponse(
        "@picture:thumbnail:" + row.id,
        undefined,
        client.picture,
        client.thumbnail
      )
      assert.equal(packet[0].readUInt16BE(0), 1)
      assert.equal(packet[0].readUInt16BE(2), 1)
      assert.equal(packet[1].length, 4)
      assert.equal((await client.picture(row.id)).width, 1)
      assert.deepEqual(await client.original(row.id), pixel)
      const next = await read(server, "@media-more:" + page.media_next)
      assert.equal(next.entries.length, 1)
      const [video] = next.entries
      assert.equal(video.kind, "video")
      assert.equal(video.media_duration, 65)
      assert.equal(video.video_format, 1)
      assert.equal(video.video_size, movie.sizeBytes)
      assert.equal(video.media_full, false)
      assert.equal((await read(server, "@media-tile:" + video.id)).media_ready, video.id)
      assert.equal((await client.thumbnail(video.id)).height, 1)
      await assert.rejects(client.original(video.id))
      assert.equal((await open("@media-more:" + page.media_next)).ok, false)
      assert.equal((await client.picture(row.id)).height, 1)
    }
  )
}

test(
  "an unknown task or thumbnail key cannot request a file or list a workspace",
  local,
  async (t) => {
    const server = await gallery(t)
    const before = server.requests.length
    for (const action of ["page", "more", "tile"]) {
      const start = "@media-" + action + ":"
      assert.equal((await server.open(start + randomUUID())).ok, false)
      for (const invalid of [
        image.fileId + "/../" + randomUUID(),
        image.name,
        image.fileId + "?secret",
        itemId.slice(1)
      ])
        assert.equal(openRoute(start + invalid), false)
    }
    assert.equal(server.requests.length, before)
    assert.equal(openRoute("media:tree:1/../2"), false)
  }
)

for (const change of [
  "hidden",
  "conflicting mirror",
  "duplicate file",
  "moved",
  "nested",
  "hidden session",
  "tool without provenance",
  "future cursor"
]) {
  test(
    "the Media page suppresses " + change + " before issuing any file handle",
    local,
    async (t) => {
      const server = await gallery(t)
      const { detail, navigation, data } = server
      if (change === "hidden") detail.items[0].visibility = "private"
      if (change === "conflicting mirror") detail.conversation[0].text = "different"
      if (change === "duplicate file") data.media.push(first)
      if (change === "moved") detail.session.workspaceId = "other"
      if (change === "nested") detail.items[0].parentToolCallId = "nested"
      if (change === "hidden session") navigation.sessions[0].metadata = { visibility: "hidden" }
      if (change === "tool without provenance") data.media[0].source = "tool"
      if (change === "future cursor") detail.hasNewer = true
      const result = await read(server, server.route)
      assert.equal(result.ok, true)
      assert.deepEqual(result.entries, [])
      assert.equal(result.truncated, true)
      assert.ok(!JSON.stringify(result).includes(image.name))
      assert.ok(!server.requests.some((request) => request.startsWith(url)))
    }
  )
}

for (const change of [
  "replaced workspace",
  "moved source",
  "changed account",
  "withdrawn attachment",
  "older transcript",
  "changed revision",
  "lost ownership"
]) {
  test(
    "workspace media rechecks " + change + " before a preview, original and export",
    local,
    async (t) => {
      const server = await gallery(t)
      const { detail, navigation, client } = server
      const page = await read(server, server.route)
      const { id } = page.entries[0]
      if (change === "replaced workspace")
        navigation.workspaces[0].createdAt = "2026-01-01T01:02:03.000Z"
      if (change === "moved source") detail.items[0].id = randomUUID()
      if (change === "changed account") detail.session.harnessAccountId = "other"
      if (change === "withdrawn attachment") detail.items[0].attachments = []
      if (change === "older transcript") detail.eventCursor--
      if (change === "changed revision") detail.items[0].revision++
      if (change === "lost ownership") navigation.sessions[0].workspaceId = "unknown"
      assert.equal((await read(server, "@media-tile:" + id)).ok, false)
      await assert.rejects(client.picture(id))
      await assert.rejects(client.original(id))
      assert.ok(!server.requests.some((request) => request.startsWith(url)))
    }
  )
}

test(
  "a media refresh invalidates a pending page and every earlier image handle",
  local,
  async (t) => {
    const server = await gallery(t)
    const page = await read(server, server.route)
    const { id } = page.entries[0]
    const old = await server.open("@media-tile:" + id)
    assert.ok(old.waiting)
    const next = await read(server, server.route)
    assert.notEqual(next.entries[0].id, id)
    assert.equal((await server.open("@media-page:" + old.media_poll)).ok, false)
    assert.equal((await server.open("@media-more:" + page.media_next)).ok, false)
    await assert.rejects(server.client.picture(id))
    assert.equal((await server.client.picture(next.entries[0].id)).height, 1)
  }
)

test("a changed owner during a media download withholds the completed image", local, async (t) => {
  const server = await gallery(t)
  const page = await read(server, server.route)
  let loads = 0
  server.routes[url] = () => {
    loads++
    server.navigation.sessions[0].isArchived = true
    return bytes
  }
  await assert.rejects(server.client.picture(page.entries[0].id))
  assert.equal(loads, 1)
})

test(
  "older media resolves a matching public transcript page and rechecks its position",
  local,
  async (t) => {
    const server = await gallery(t)
    const older = { ...server.detail.items[0], sequence: 0 }
    server.detail.items.splice(0, 1)
    mirrorTranscript(server.detail)
    server.detail.hasMore = true
    server.detail.nextBefore = "2"
    const page = {
      eventCursor: server.detail.eventCursor,
      items: [older],
      hasNewer: true,
      hasMore: false,
      nextAfter: "after:0"
    }
    const history = "GET /v1/sessions/" + sessionId + "/transcript?limit=64&before=2"
    server.routes[history] = () => ({ status: 200, body: page })
    const result = await read(server, server.route)
    const { id } = result.entries[0]
    assert.deepEqual(await server.client.original(id), pixel)
    page.items[0].sequence = 1
    page.nextAfter = "after:1"
    await assert.rejects(server.client.original(id))
    assert.equal(server.requests.filter((request) => request === url).length, 1)
  }
)

async function chunk(client, key, offset) {
  const request = "@media-video:" + key + ":" + offset
  const signal = AbortSignal.timeout(8000)
  while (true) {
    const [size, body] = videoResponse(request, client.video)
    const length = size.readUInt32BE()
    if (!length) return undefined
    if (length !== 0xffffffff) {
      assert.equal(body.length, length)
      return body
    }
    await setImmediate(undefined, { signal })
  }
}

function movieFile(t, server, mode) {
  const name = "GET /v1/files/" + movie.fileId
  const videoData = Buffer.alloc(524288 + 57, 127)
  videoData.writeUInt32BE(20)
  videoData.write("ftypisom", 4)
  videoData.writeUInt32BE(0, 12)
  videoData.write("isom", 16)
  videoData.writeUInt32BE(videoData.length - 20, 20)
  videoData.write("mdat", 24)
  const headers = { "Content-Type": movie.mimeType, "Content-Length": String(videoData.length) }
  server.routes[name] = () => ({ status: 200, headers, bytes: videoData })
  const attachment = { ...movie, sizeBytes: videoData.length }
  server.data.media = [{ ...second, attachment }]
  server.detail.items[0].attachments = [image, attachment]
  mirrorTranscript(server.detail)
  t.after(() =>
    assert.equal(server.requests.filter((x) => x === name).length, mode === "withdrawn" ? 0 : 1)
  )
  return videoData
}

for (const mode of [
  "interactive",
  "read-only",
  "withdrawn",
  "removed during playback",
  "new visit"
]) {
  test(
    "workspace video verifies ownership and releases only sequential chunks in " + mode,
    local,
    async (t) => {
      const server = await gallery(t, mode === "interactive" ? mode : "read-only")
      const { client } = server
      const videoData = movieFile(t, server, mode)
      const [row] = (await read(server, server.route)).entries
      assert.equal(row.video_format, 1)
      assert.equal(row.video_size, videoData.length)
      assert.equal(await chunk(client, movie.fileId, 0), undefined)
      if (mode === "withdrawn") server.detail.items[0].attachments = []
      const firstBlock = await chunk(client, row.id, 0)
      if (mode === "withdrawn") {
        assert.equal(firstBlock, undefined)
        return
      }
      assert.deepEqual(firstBlock, videoData.subarray(0, 524288))
      if (mode === "removed during playback") server.detail.items[0].attachments = []
      if (mode === "new visit") await read(server, server.route)
      const last = await chunk(client, row.id, 524288)
      if (mode === "removed during playback" || mode === "new visit") assert.equal(last, undefined)
      else assert.deepEqual(last, videoData.subarray(524288))
      assert.equal(await chunk(client, row.id, 524288), undefined)
    }
  )
}
