import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { test } from "node:test"
import { crc32 } from "node:zlib"

import * as raster from "./raster.mjs"
import { clipboardPng, decodePicture, reducePicture } from "./staging.mjs"

const red = [255, 0, 0, 255]
const blue = [0, 0, 255, 255]

function redBlueGif() {
  return Buffer.from(
    "47494638396102000100800000ff00000000ff2c0000000002000100000202440a003b",
    "hex"
  )
}

test("clipboard conversion turns a two-color GIF into a full-size PNG", async () => {
  const png = await clipboardPng(redBlueGif())
  assert.ok(Buffer.isBuffer(png))
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a")
  assert.deepEqual(await decodePicture(png), {
    width: 2,
    height: 1,
    pixels: Buffer.from([...red, ...blue])
  })
})

test("clipboard conversion enforces the original pixel limit", async () => {
  const png = await clipboardPng(redBlueGif())
  png.writeUInt32BE(8000, 16)
  png.writeUInt32BE(6001, 20)
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29)
  await assert.rejects(clipboardPng(png), /pixel limit/)
})

test("resizing raw RGBA to a narrower aspect ratio preserves both rows", async () => {
  const pixels = Buffer.from([...red, ...red, ...blue, ...blue])
  const result = await reducePicture({ pixels, width: 2, height: 2 }, { width: 1, height: 2 })
  assert.deepEqual(result, Buffer.from([...red, ...blue]))
})

test("Sharp input errors reject the raster promises", async () => {
  const empty = Buffer.alloc(0)
  await assert.rejects(raster.decode(empty, 1, 1), /empty/i)
  await assert.rejects(raster.clipboard(empty), /empty/i)
  await assert.rejects(raster.resize(empty, 1, 1, 1, 1), /empty/i)
})

test("the packaged reader checks the original view and bounds native RGBA output", async (t) => {
  const gif = redBlueGif()
  const framed = new Uint8Array(gif.length + 2)
  framed.set(gif, 1)
  const view = framed.subarray(1, -1)
  const pixels = Buffer.from([...red, ...blue])
  let result = { pixels, width: 2, height: 1 }
  const { staging } = await packaged(t, {
    decode(original, maxWidth, maxHeight) {
      assert.deepEqual(original, gif)
      assert.deepEqual([maxWidth, maxHeight], [640, 560])
      return result
    }
  })

  assert.throws(() => staging.checkedRaster(framed), /Unsupported image/)
  await assert.rejects(staging.decodeThumbnail(framed), /Unsupported image/)
  assert.deepEqual(await staging.decodeThumbnail(view), { width: 2, height: 1, pixels })

  for (const invalid of [
    { width: 641, height: 1, pixels: Buffer.alloc(641 * 4) },
    { width: 1, height: 561, pixels: Buffer.alloc(561 * 4) },
    { width: 2, height: 1, pixels: new Uint8Array(8) },
    { width: 2, height: 1, pixels: Buffer.alloc(7) }
  ]) {
    result = invalid
    await assert.rejects(staging.decodeThumbnail(view), /Invalid image pixels/)
  }
})

test("synchronous imaging failures reach callers as rejected promises", async (t) => {
  const broken = Buffer.from("GIF89a")
  const { adapter, staging } = await packaged(t, {
    decode() {
      throw new Error("Invalid frame")
    },
    clipboard(original) {
      assert.deepEqual(original, broken)
      throw new Error("Invalid clipboard source")
    },
    resize(pixels, ...sizes) {
      assert.equal(pixels, broken)
      assert.deepEqual(sizes, [4, 3, 2, 1])
      throw new Error("Invalid pixel buffer")
    }
  })

  await assert.rejects(adapter.decode(broken, 2, 1), /Invalid frame/)
  await assert.rejects(staging.clipboardPng(broken), /Invalid clipboard source/)
  await assert.rejects(adapter.resize(broken, 4, 3, 2, 1), /Invalid pixel buffer/)
})

async function packaged(t, methods) {
  const id = encodeURIComponent(t.name)
  const staging = new URL("./staging.mjs?" + id, import.meta.url).href
  const adapter = new URL("./mac/raster.mjs?" + id, import.meta.url).href
  const binding = "data:text/javascript,export const imaging = {}#" + id
  const { imaging } = await import(binding)
  Object.assign(imaging, methods)

  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === staging && specifier === "./raster.mjs")
        return { url: adapter, shortCircuit: true }
      if (context.parentURL === adapter && specifier === "./imaging.mjs")
        return { url: binding, shortCircuit: true }
      return next(specifier, context)
    }
  })
  try {
    return { staging: await import(staging), adapter: await import(adapter) }
  } finally {
    hooks.deregister()
  }
}
