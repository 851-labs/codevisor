import assert from "node:assert/strict"
import { hash, randomUUID } from "node:crypto"
import { PassThrough } from "node:stream"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { photo } from "./remote-image-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { exampleTree } from "./remote-tree-fixture.mjs"

async function setup(t, options) {
  const f = await activeOffice(t)
  const tree = exampleTree(f.data)
  const sample = await photo(f.data, tree, options)
  const root = f.room.snapshot().workspaces[0].home.folder
  const page = await f.relay(root)
  const entry = page.entries.find((row) => row.title === tree.image.name)
  assert.ok(entry.raster)
  const route = "@workspace-picture:" + entry.id
  const open = () => f.room.open(route)
  return { ...f, ...tree, ...sample, entry, open, route, handle: root }
}

test(
  "a remote JPEG uses the workspace wire format and its original export is reverified on that machine",
  mac,
  async (t) => {
    const f = await setup(t)
    const outgoing = new PassThrough()
    const incoming = new PassThrough()
    const parts = []
    outgoing.on("data", (v) => parts.push(v))
    const reader = serveReader(
      "{}",
      () => assert.fail("No local images"),
      { peer: f.fleet.resolve },
      incoming,
      outgoing
    )
    incoming.end(
      "@peer:" + randomUUID() + ":" + f.route + "\n@peer:" + f.key + ":" + f.route + "\n"
    )
    await reader
    const packet = Buffer.concat(parts)
    assert.equal(packet.subarray(0, 3).toString(), "{}\n")
    assert.equal(packet.readUInt32BE(3), 0)
    assert.equal(packet.readUInt16BE(7), 8)
    assert.equal(packet.readUInt16BE(9), 4)
    assert.equal(packet[11 + 8 * 4 * 4], 0)
    const key = packet.subarray(-36).toString()
    assert.match(key, /^[a-f0-9-]{36}$/)
    assert.deepEqual(f.events, ["metadata", "file", "metadata"])
    assert.deepEqual(await f.images.original(key), f.bytes)
    assert.equal(f.events.length, 6)
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
    assert.doesNotMatch(packet.toString(), /\/srv|fs\/file/)
  }
)

for (const ext of ["png", "webp"])
  test("remote " + ext + " can be viewed and replaced handles stop working", mac, async (t) => {
    const f = await setup(t, { ext })
    const first = await f.open()
    const next = await f.open()
    assert.equal(first.width, 8)
    assert.equal(first.height, 4)
    assert.notEqual(next.exportKey, first.exportKey)
    await assert.rejects(f.images.original(first.exportKey))
    assert.deepEqual(await f.images.original(next.exportKey), f.bytes)
    f.image.isSymbolicLink = true
    await assert.rejects(f.images.original(next.exportKey))
  })

test(
  "remote previews reject cross-room routes, text, aliases and unavailable originals before transfer",
  mac,
  async (t) => {
    const f = await setup(t)
    await assert.rejects(f.room.open("@workspace-picture:@source:" + randomUUID()))
    const other = (await f.relay(f.handle)).entries[2]
    await assert.rejects(f.room.open("@workspace-picture:" + other.id))
    assert.equal((await f.relay(f.entry.id)).ok, false)
    const base = { ...f.info }
    for (const bad of [
      { path: base.path + ".copy" },
      { content: "file text" },
      { size: 0 },
      { size: 33554433 },
      { writable: true },
      { version: 0 }
    ]) {
      Object.assign(f.info, base, bad)
      await assert.rejects(f.open())
    }
    assert.ok(!f.events.includes("file"))
  }
)

test(
  "wrong lengths, image kinds, version and response metadata never produce export handles",
  mac,
  async (t) => {
    const f = await setup(t)
    const body = f.bytes
    const ok = { ...f.reply }
    for (const bad of [
      { status: 206 },
      { bytes: body.subarray(1) },
      { bytes: Buffer.concat([body, Buffer.of(0)]) },
      { bytes: Buffer.alloc(body.length) },
      { headers: [["content-type", "image/jpeg"]] },
      { headers: [["content-type", "image/png"], f.headers[1]] },
      { headers: [f.headers[0], ["content-disposition", "inline; filename=other.jpg"]] }
    ]) {
      Object.assign(f.reply, { status: 200 }, ok, bad)
      await assert.rejects(f.open())
    }
    Object.assign(f.reply, { status: 200 }, ok)
    f.info.version = "1".repeat(64)
    await assert.rejects(f.open())
  }
)

test(
  "a file changed during transfer or before export never yields another document's bytes",
  mac,
  async (t) => {
    const f = await setup(t)
    const first = await f.open()
    f.hooks.image = () => {
      f.info.version = "1".repeat(64)
    }
    await assert.rejects(f.open())
    const before = f.events.filter((e) => e === "file").length
    await assert.rejects(f.images.original(first.exportKey))
    assert.equal(f.events.filter((e) => e === "file").length, before)
    f.info.version = hash("sha256", f.bytes)
    f.hooks.image = () => {
      f.nav.checkouts[0].path = "/unrelated"
    }
    await assert.rejects(f.open())
  }
)

test(
  "a dropped image disappears from the room and its retained export is revoked",
  mac,
  async (t) => {
    const f = await setup(t)
    const first = await f.open()
    f.entries.splice(f.entries.indexOf(f.image), 1)
    await f.relay(f.handle)
    await assert.rejects(f.images.original(first.exportKey))
    await assert.rejects(f.open())
  }
)

test("only a canonical remote raster file request is eligible for streaming", () => {
  for (const path of ["fs/file?path=%2Fa%2Fone.png", "fs/file?path=%2Fa%2Ftwo+three.jpg"]) {
    assert.equal(remoteRoute(path, "GET"), true)
    for (const method of ["PUT", "DELETE", "PATCH", "POST"])
      assert.equal(remoteRoute(path, method), false)
  }
  for (const path of [
    "fs/file?path=%2Fsample",
    "fs/file?path=%2Fa%2F..%2Fphoto.jpg",
    "fs/file?path=%2Fimage.svg",
    "fs/file?path=%2Fa%2Fimg.png&preview=1",
    "fs/file?path=%2Fa%2F.hidden.jpg",
    "fs/file?path=/a.png"
  ])
    assert.equal(remoteRoute(path, "GET"), false)
})
