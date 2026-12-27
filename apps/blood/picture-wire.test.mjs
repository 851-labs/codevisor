import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"

import { copyResponse, imagePacket, pictureResponse, pixels } from "./picture-wire.mjs"

const id = "d8bd2d2a-9f24-4b8c-b39d-9bef896e3832"

test("bounded RGBA packets stay separate from line-oriented navigation", async () => {
  const image = { width: 1025, height: 513, pixels: Buffer.alloc(1025 * 513 * 4, 10) }
  const requests = []
  const files = {
    picture(key) {
      requests.push(["draft", key])
      return image
    }
  }
  const chat = (key) => {
    requests.push(["chat", key])
    return image
  }
  for (const source of ["draft", "chat"]) {
    const [header, body] = await pictureResponse("@picture:" + source + ":" + id, files, chat)
    assert.deepEqual([...header], [4, 1, 2, 1])
    assert.equal(body, image.pixels)
    assert.ok(body.length > 1048576)
  }
  assert.deepEqual(requests, [
    ["draft", id],
    ["chat", id]
  ])
})

test("malformed or expired picture requests return the four-byte empty header", async () => {
  const failed = [Buffer.alloc(4)]
  let calls = 0
  const load = () => {
    calls++
    throw new Error("expired")
  }
  const files = { picture: load }
  for (const suffix of [
    id,
    "draft:/tmp/pic",
    "chat:" + id + ":2",
    "draft:" + id + "\n@send:{}",
    "file:" + id,
    "chat:"
  ]) {
    assert.deepEqual(await pictureResponse("@picture:" + suffix, files, load), failed)
  }
  assert.equal(calls, 0)
  assert.deepEqual(await pictureResponse("@picture:draft:" + id, files, load), failed)
  assert.deepEqual(await pictureResponse("@picture:chat:" + id, files, load), failed)
  assert.equal(calls, 2)
})

test("bounds and raw length are checked before publishing a picture header", async () => {
  for (const [width, height, length] of [
    [0, 1, 0],
    [1, 0, 0],
    [1.5, 2, 12],
    [1, 2049, 8196],
    [2049, 1, 8196],
    [1, 1, 3],
    [1, 2, 9]
  ]) {
    const bad = { width, height, pixels: Buffer.alloc(length) }
    assert.throws(() => pixels(bad))
    assert.deepEqual(await pictureResponse("@picture:chat:" + id, undefined, () => bad), [
      Buffer.alloc(4)
    ])
  }
})

test("copy requests use the full oriented original, including transparency, for both attachment sources", async () => {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const bytes = await sharp({
    create: { channels: 4, width: 2652, height: 3, background: { r: 210, g: 4, b: 5, alpha: 0.5 } }
  })
    .webp({ lossless: true })
    .withMetadata({ orientation: 6 })
    .toBuffer()
  const reads = []
  const draft = {
    original(key) {
      reads.push(["draft", key])
      return bytes
    }
  }
  const chat = (key) => {
    reads.push(["chat", key])
    return bytes
  }
  for (const kind of ["draft", "chat"]) {
    const [size, png] = await copyResponse("@copy-picture:" + kind + ":" + id, draft, chat)
    assert.equal(size.readUInt32BE(), png.length)
    const metadata = await sharp(png).metadata()
    assert.equal(metadata.format, "png")
    assert.equal(metadata.height, 2652)
    assert.equal(metadata.width, 3)
    assert.ok(metadata.hasAlpha)
    assert.equal(metadata.orientation, undefined)
  }
  assert.deepEqual(reads, [
    ["draft", id],
    ["chat", id]
  ])
})

const invalid = async () => Buffer.from("not an image")
const stale = async () => {
  throw new Error("expired")
}

test("copy rejects stale grants, non-image originals and cross-protocol requests", async () => {
  const failed = [Buffer.alloc(4)]
  for (const read of [invalid, stale]) {
    assert.deepEqual(await copyResponse("@copy-picture:chat:" + id, undefined, read), failed)
  }
  const reads = []
  for (const route of [
    "@picture:chat:" + id,
    "@copy-picture:chat:../../id",
    "@copy-picture:chat:" + id + "?token"
  ]) {
    assert.deepEqual(await copyResponse(route, undefined, () => reads.push(route)), failed)
  }
  assert.deepEqual(reads, [])
})

test("the preview pyramid stops at 256 and retains even coverage of narrow strokes", async () => {
  const width = 1025,
    height = 17
  const buffer = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x += 4) buffer.writeUInt32BE(0xff7030ff, (y * width + x) * 4)
  const [, full, count, ...parts] = await imagePacket({ width, height, pixels: buffer })
  assert.equal(full, buffer)
  assert.equal(count[0], 3)
  const levels = parts.filter((_, i) => i % 2 === 1)
  assert.deepEqual(
    levels.map((layer) => layer.length),
    [513 * 9 * 4, 257 * 5 * 4, 129 * 3 * 4]
  )
  const pixel = levels.at(-1).subarray(4 * 125, 4 * 126)
  assert.ok(pixel[3] > 45 && pixel[3] < 80)
  assert.ok(pixel[0] > 230 && pixel[2] < 60)
  assert.equal((await imagePacket({ width: 1, height: 1, pixels: Buffer.alloc(4) })).length, 3)
})

test("preview and worktree use the same physical pixel fit at Retina and normal scale", async () => {
  const image = { width: 2048, height: 1312, pixels: Buffer.alloc(2048 * 1312 * 4) }
  for (const [width, height, scale, expected] of [
    [420, 320, 2, [584, 374]],
    [1280, 820, 1, [1094, 701]],
    [1920, 1080, 1, [1500, 961]]
  ]) {
    const packet = await imagePacket(image, { width, height, scale })
    const route = "@picture:chat:" + id + ":" + width + "x" + height + "@" + scale * 1000
    const live = await pictureResponse(route, null, () => image)
    assert.deepEqual(
      packet.map((layer) => layer.length),
      live.map((layer) => layer.length)
    )
    const levels = live
      .slice(3)
      .filter((_, i) => i % 2 === 0)
      .map((header) => [header.readUInt16BE(), header.readUInt16BE(2)])
    assert.ok(levels.some(([w, h]) => w === expected[0] && h === expected[1]))
    assert.equal(live[2][0], levels.length)
    assert.ok(levels.length <= 4)
  }
})
