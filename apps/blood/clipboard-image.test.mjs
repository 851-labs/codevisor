import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { crc32, deflateSync } from "node:zlib"

import { Selections } from "./staging.mjs"

const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 255, 64])
const imageLimit = 32 * 1024 * 1024
const fileId = "dc9662ec-d99a-4193-a67e-93f696e14061"

function selections(t, options) {
  const files = new Selections(options)
  t.after(() => files.close())
  return files
}

function chunk(type, data) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(type, 4, 4, "ascii")
  bytes.set(data, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function pngHeader(width, height, color = 6) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, color], 8)
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header)])
}

function encodedPng(width, height, data) {
  return Buffer.concat([
    pngHeader(width, height),
    chunk("IDAT", data),
    chunk("IEND", Buffer.alloc(0))
  ])
}

function png(width = 2, height = 1) {
  const row = Buffer.alloc(1 + width * 4)
  row.fill(pixels, 1)
  return encodedPng(width, height, deflateSync(Buffer.alloc(row.length * height, row)))
}

test("pasting snapshots only the supplied Buffer view before yielding", async (t) => {
  const files = selections(t)
  const original = png()
  const framed = Buffer.concat([Buffer.of(1), original, Buffer.of(2)])
  const pending = files.stagePng(framed.subarray(1, -1))
  framed.fill(0)
  const asset = await pending

  assert.ok(files.valid([asset.id]))
  assert.match(asset.name, /^Pasted image \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}\.png$/)
  assert.deepEqual(asset, {
    id: asset.id,
    name: asset.name,
    width: 2,
    height: 1,
    rgba: pixels.toString("base64")
  })
  assert.deepEqual(await files.original(asset.id), original)
  assert.deepEqual(await files.picture(asset.id), { width: 2, height: 1, pixels })
  await assert.rejects(files.upload([asset.id]), /Unavailable attachments/)
})

test("pasting a screenshot stages only the visible image without clipboard metadata", async (t) => {
  const bytes = png()
  const tag = Buffer.from("Comment\0internal clipboard label")
  const source = Buffer.concat([
    bytes.subarray(0, 33),
    chunk("tEXt", tag),
    chunk("coPy", tag),
    bytes.subarray(33)
  ])
  const files = selections(t)
  const { id } = await files.stagePng(source)
  const stored = await files.original(id)
  assert.equal(stored.includes(tag), false)
  assert.deepEqual(await files.picture(id), { width: 2, height: 1, pixels })
})

test("pasting rejects a pathological number of small PNG chunks", async (t) => {
  const bytes = png()
  const empty = chunk("paDd", Buffer.alloc(0))
  const source = Buffer.concat([
    bytes.subarray(0, -12),
    ...Array(65536).fill(empty),
    bytes.subarray(-12)
  ])
  await assert.rejects(selections(t).stagePng(source), /chunks/)
})

test("the paste thumbnail fits the composer and release invalidates the original", async (t) => {
  const files = selections(t)
  const { id, width, height, rgba } = await files.stagePng(png(640, 560))
  assert.deepEqual([width, height], [320, 280])
  assert.equal(Buffer.from(rgba, "base64").length, 320 * 280 * 4)
  const picture = await files.picture(id)
  assert.deepEqual([picture.width, picture.height], [640, 560])

  await files.release(id)
  assert.equal(files.valid([id]), false)
  await assert.rejects(files.original(id), /Unavailable picture/)
  await assert.rejects(files.picture(id), /Unavailable picture/)
})

test("only send uploads a paste and retries reuse the verified receipt", async (t) => {
  const original = png()
  const files = selections(t, { send })
  let calls = 0
  const { id, name } = await files.stagePng(original)
  const expected = { name, mimeType: "image/png", sizeBytes: original.length, kind: "image" }
  assert.equal(calls, 0)

  const refs = await files.upload([id])
  assert.deepEqual(refs, [{ fileId, ...expected }])
  assert.deepEqual(await files.upload([id]), refs)
  assert.equal(calls, 1)

  files.forgetUpload(id, fileId)
  assert.equal(calls, 1)
  assert.deepEqual(await files.upload([id]), refs)
  assert.equal(calls, 2)
  await files.release(id)
  await assert.rejects(files.upload([id]), /Unavailable attachments/)
  assert.equal(calls, 2)

  async function send(metadata, body) {
    calls++
    const chunks = []
    for await (const part of body) chunks.push(part)
    const bytes = Buffer.concat(chunks)
    assert.deepEqual(bytes, original)
    assert.deepEqual(metadata.header, original.subarray(0, 32))
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    return { id: fileId, ...expected, sha256, createdAt: "2026-01-01T00:00:00.000Z" }
  }
})

test("pasted images require a complete, decodable PNG in a nonempty Buffer", async (t) => {
  const files = selections(t)
  const valid = png()
  const badChecksum = Buffer.from(valid)
  badChecksum[badChecksum.length - 1] ^= 1
  const gif = Buffer.from(
    "47494638396101000100800000ff00000000ff2c00000000010001000002024401003b",
    "hex"
  )
  for (const input of [
    null,
    valid.toString("base64"),
    Uint8Array.from(valid),
    Buffer.alloc(0),
    Buffer.of(0),
    gif,
    valid.subarray(0, 8),
    valid.subarray(0, 33),
    valid.subarray(0, -12),
    badChecksum,
    Buffer.concat([pngHeader(2, 1, 5), valid.subarray(33)]),
    Buffer.concat([valid, Buffer.of(0)]),
    encodedPng(2, 1, Buffer.from("invalid compressed pixels"))
  ]) {
    await assert.rejects(files.stagePng(input))
  }
  const { id } = await files.stagePng(valid)
  assert.ok(files.valid([id]))
})

test("indexed PNGs need a palette followed by contiguous pixel data", async (t) => {
  const files = selections(t)
  const header = pngHeader(2, 1, 3)
  const palette = chunk("PLTE", Buffer.from([255, 0, 0, 0, 0, 255]))
  const alpha = chunk("tRNS", Buffer.from([255, 64]))
  const compressed = deflateSync(Buffer.from([0, 0, 1]))
  const first = chunk("IDAT", compressed.subarray(0, 3))
  const last = chunk("IDAT", compressed.subarray(3))
  const end = chunk("IEND", Buffer.alloc(0))
  const image = (...parts) => Buffer.concat([header, ...parts, end])

  const asset = await files.stagePng(image(palette, alpha, first, last))
  assert.deepEqual(Buffer.from(asset.rgba, "base64"), pixels)
  await assert.rejects(files.stagePng(image(first, last)), /palette/)
  await assert.rejects(files.stagePng(image(palette, palette, first, last)), /palette/)
  await assert.rejects(files.stagePng(image(palette, first, alpha, last)), /Separated/)
})

test("source dimensions must fit the native edge, aspect ratio and pixel limits", async (t) => {
  const files = selections(t)
  const row = deflateSync(Buffer.concat([Buffer.of(0), pixels]))
  for (const [width, height] of [
    [0, 1],
    [1, 0],
    [32769, 17],
    [17, 32769],
    [2049, 1],
    [1, 2049],
    [8000, 6001]
  ]) {
    await assert.rejects(files.stagePng(encodedPng(width, height, row)), /dimensions/)
  }
  const strip = await files.stagePng(png(32768, 16))
  assert.deepEqual([strip.width, strip.height], [320, 1])
})

test("the upload limit can lower the inclusive 32 MiB paste cap", async (t) => {
  const bytes = png()
  for (const maxBytes of [0, bytes.length - 1]) {
    await assert.rejects(selections(t, { maxBytes }).stagePng(bytes), /too large/)
  }
  const limited = selections(t, { maxBytes: bytes.length })
  const exact = await limited.stagePng(bytes)
  assert.deepEqual(await limited.original(exact.id), bytes)

  const files = selections(t)
  const block = chunk("paDd", Buffer.alloc(1024 * 1024 - 12))
  const tail = chunk("paDd", Buffer.alloc(block.length - bytes.length - 12))
  const framed = Buffer.concat([
    bytes.subarray(0, -12),
    ...Array(31).fill(block),
    tail,
    bytes.subarray(-12),
    Buffer.of(0)
  ])
  assert.equal(framed.length, imageLimit + 1)
  await assert.rejects(files.stagePng(framed), /too large/)
  const asset = await files.stagePng(framed.subarray(0, imageLimit))
  assert.deepEqual([asset.width, asset.height], [2, 1])
})

test("unlinked pastes share storage and send limits with picked files", async (t) => {
  const files = selections(t)
  const root = await mkdtemp(join(tmpdir(), "blood-paste-"))
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR"
  const saved = process.env[key]
  t.after(async () => {
    if (saved === undefined) delete process.env[key]
    else process.env[key] = saved
    await rm(root, { recursive: true, force: true })
  })
  process.env[key] = root
  assert.equal(tmpdir(), root)
  const path = join(root, "note.txt")
  await writeFile(path, "local")
  const ids = []
  for (let i = 0; i < 63; i++) ids.push((await files.stage(path)).id)

  const bytes = png()
  const results = await Promise.allSettled([files.stagePng(bytes), files.stagePng(bytes)])
  const accepted = results.filter((result) => result.status === "fulfilled")
  assert.equal(accepted.length, 1)
  const rejected = results.find((result) => result.status === "rejected")
  assert.match(rejected.reason.message, /storage is full/)
  const { id } = accepted[0].value
  assert.deepEqual(await readdir(root), ["note.txt"])
  assert.deepEqual(await files.original(id), bytes)
  assert.ok(files.valid([id, ...ids.slice(0, 9)]))
  assert.equal(files.valid([id, ...ids.slice(0, 10)]), false)
  await assert.rejects(files.stagePng(bytes), /storage is full/)

  await files.release(id)
  const next = await files.stagePng(bytes)
  assert.ok(files.valid([next.id]))
  await files.close()
  await assert.rejects(files.original(next.id), /Unavailable picture/)
})

test("closing during a paste prevents any late or subsequent selection", async (t) => {
  const files = selections(t)
  const bytes = png()
  const pending = files.stagePng(bytes)
  await Promise.all([assert.rejects(pending, /Client closed/), files.close()])
  await assert.rejects(files.stagePng(bytes), /Client closed/)
})
