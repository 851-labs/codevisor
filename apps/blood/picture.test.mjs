import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { crc32 } from "node:zlib"

import { decodePicture, Selections } from "./staging.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const icon = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))
const fileId = "d6520d89-481c-4a44-b72a-311ce3daad80"

function selections(t, send) {
  const files = new Selections({ send })
  t.after(() => files.close())
  return files
}

async function localFile(t, name, bytes) {
  const root = await mkdtemp(join(tmpdir(), "blood-picture-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, name)
  await writeFile(path, bytes)
  return path
}

function redImage(width, height) {
  return sharp({ create: { width, height, channels: 3, background: "#ff0000" } })
}

function checkSize(picture, width, height) {
  assert.equal(picture.width, width)
  assert.equal(picture.height, height)
  assert.ok(Buffer.isBuffer(picture.pixels))
  assert.equal(picture.pixels.length, width * height * 4)
}

test("byte views and staged pictures preserve straight RGBA without enlargement", async (t) => {
  const pixels = Buffer.from([220, 10, 90, 64, 23, 80, 130, 255])
  const png = await sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } })
    .png()
    .toBuffer()
  const framed = new Uint8Array(png.length + 4)
  framed.set(png, 2)
  const expected = { width: 2, height: 1, pixels }
  assert.deepEqual(await decodePicture(framed.subarray(2, -2)), expected)

  const files = selections(t)
  const asset = await files.stage(await localFile(t, "alpha.png", png))
  assert.deepEqual(asset, {
    id: asset.id,
    name: "alpha.png",
    width: 2,
    height: 1,
    rgba: pixels.toString("base64")
  })
  assert.deepEqual(await files.picture(asset.id), expected)
})

test("pictures and uploads keep the staged bytes after source replacement", async (t) => {
  const original = await redImage(2560, 40).png({ compressionLevel: 0 }).toBuffer()
  const path = await localFile(t, "wide.png", original)
  let uploads = 0
  const files = selections(t, send)
  const asset = await files.stage(path)
  assert.equal(asset.width, 320)
  assert.equal(asset.height, 5)
  await writeFile(path, await readFile(icon))

  checkSize(await files.picture(asset.id), 2048, 32)
  assert.equal(uploads, 0)
  const refs = await files.upload([asset.id])
  checkSize(await files.picture(asset.id), 2048, 32)
  await assert.rejects(files.picture(refs[0].fileId))
  assert.deepEqual(await files.upload([asset.id]), refs)
  assert.equal(uploads, 1)

  async function send(metadata, body) {
    uploads++
    const chunks = []
    for await (const chunk of body) {
      chunks.push(chunk)
      if (chunks.length === 1) checkSize(await files.picture(asset.id), 2048, 32)
    }
    assert.deepEqual(Buffer.concat(chunks), original)
    return { ...metadata, id: fileId, kind: "image", createdAt: "2026-01-01T00:00:00.000Z" }
  }
})

test("EXIF orientation applies to the portrait picture and the smaller thumbnail", async (t) => {
  const jpeg = await redImage(2560, 40).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const files = selections(t)
  const asset = await files.stage(await localFile(t, "portrait.jpg", jpeg))
  assert.equal(asset.width, 4)
  assert.equal(asset.height, 280)
  assert.equal(Buffer.from(asset.rgba, "base64").length, 4 * 280 * 4)
  checkSize(await files.picture(asset.id), 32, 2048)
})

test("GIF and WebP originals decode to opaque RGBA", async () => {
  const gif = await redImage(1, 1).gif().toBuffer()
  const webp = await redImage(1, 1).webp({ lossless: true }).toBuffer()
  const expected = { width: 1, height: 1, pixels: Buffer.from([255, 0, 0, 255]) }
  for (const bytes of [gif, webp]) assert.deepEqual(await decodePicture(bytes), expected)
})

test("only a retained selection ID can open a staged image", async (t) => {
  const files = selections(t)
  const { id } = await files.stage(icon)
  for (const input of [null, "", fileId, icon, "https://example.org/a.png", [id], { id }]) {
    await assert.rejects(files.picture(input))
    await assert.rejects(decodePicture(input))
  }
  await assert.rejects(selections(t).picture(id))
  checkSize(await files.picture(id), 256, 256)
})

test("a staged picture needs an image MIME type and a valid supported raster", async (t) => {
  const files = selections(t)
  const png = await readFile(icon)
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
  await assert.rejects(decodePicture(svg), /Unsupported image/)

  for (const [name, bytes] of [
    ["hidden.txt", png],
    ["vector.svg", svg],
    ["empty.png", Buffer.alloc(0)],
    ["broken.png", png.subarray(0, 33)],
    ["broken.gif", Buffer.from("GIF89a")]
  ]) {
    const asset = await files.stage(await localFile(t, name, bytes))
    assert.deepEqual(asset, { id: asset.id, name })
    await assert.rejects(files.picture(asset.id))
    assert.ok(files.valid([asset.id]))
  }
})

test("the byte decoder rejects oversized inputs before resizing", async () => {
  const png = await redImage(1, 1).png().toBuffer()
  const oversized = Buffer.alloc(32 * 1024 * 1024 + 1)
  png.copy(oversized)
  await assert.rejects(decodePicture(oversized), /too large/)

  png.writeUInt32BE(8000, 16)
  png.writeUInt32BE(6001, 20)
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29)
  await assert.rejects(decodePicture(png), /pixel limit/)
})

test("release and close invalidate both pending and future picture reads", async (t) => {
  const files = selections(t)
  const first = await files.stage(icon)
  const second = await files.stage(icon)

  const reading = files.picture(first.id)
  await Promise.all([assert.rejects(reading), files.release(first.id)])
  await assert.rejects(files.picture(first.id))

  const remaining = files.picture(second.id)
  await Promise.all([assert.rejects(remaining), files.close()])
  await assert.rejects(files.picture(second.id))
})
