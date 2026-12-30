import assert from "node:assert/strict"
import { Buffer } from "node:buffer"

export function checkImaging(imaging) {
  const gif = greenMagentaGif()
  const svg = gradientSquare()

  checkRaster(imaging, gif)
  checkMarkup(imaging, gif)
  checkResize(imaging)
  checkAvatar(imaging, svg)
  checkBuffers(imaging, gif, svg)
  checkArguments(imaging, gif, svg)
  assert.equal(imaging.recycle(Buffer.from("[]")), false)
  assert.throws(() => imaging.recycle([]))
  assert.equal(typeof imaging.listImportFolder, "function")
  assert.throws(() => imaging.listImportFolder(-1))
  assert.throws(() => imaging.account({}))
}

function checkMarkup(imaging, gif) {
  const stroke = { tool: "pen", ink: "red", width: 1, points: [{ x: 0.25, y: 0.5 }] }
  const instructions = Buffer.from(JSON.stringify({ strokes: [stroke] }))
  const png = imaging.markup(gif, instructions)
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
  const picture = imaging.decode(png, 2, 1)
  assert.deepEqual([picture.width, picture.height], [2, 1])
  assert.ok(picture.pixels[0] > 0)
  assert.throws(() => imaging.markup(gif))
  assert.throws(() => imaging.markup(gif, Buffer.from("{}")))
  assert.throws(() => imaging.markup(gif, Buffer.alloc(512 * 1024 + 1)))
  assert.throws(() => imaging.markup(instructions, instructions))
}

function greenMagentaGif() {
  const framed = Buffer.from(
    "aa4749463839610200010080000000ff00ff00ff2c0000000002000100000202440a003bff",
    "hex"
  )
  return framed.subarray(1, -1)
}

function gradientSquare() {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
    <linearGradient id="paint" x2="0" y2="1">
      <stop offset="0" stop-color="#00ff00"/>
      <stop offset="1" stop-color="#0000ff"/>
    </linearGradient>
    <rect width="16" height="16" fill="url(#paint)"/>
  </svg>`)
}

function checkRaster(imaging, gif) {
  const pixels = Buffer.from([0, 255, 0, 255, 255, 0, 255, 255])
  const expected = { pixels, width: 2, height: 1 }
  assert.deepEqual(imaging.decode(gif, Number.MAX_SAFE_INTEGER, 4), expected)

  const small = imaging.decode(gif, 1, 2)
  assert.equal(small.width, 1)
  assert.equal(small.height, 1)
  assert.ok(Buffer.isBuffer(small.pixels))
  assert.equal(small.pixels.length, 4)

  const png = imaging.clipboard(gif)
  assert.ok(Buffer.isBuffer(png))
  assert.equal(png.toString("hex", 0, 16), "89504e470d0a1a0a0000000d49484452")
  assert.equal(png.readUInt32BE(16), 2)
  assert.equal(png.readUInt32BE(20), 1)
  assert.deepEqual(imaging.decode(png, 2, 1), expected)
}

function checkResize(imaging) {
  const row = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255])
  const source = Buffer.from([1, ...row, 2]).subarray(1, -1)
  const enlarged = imaging.resize(source, 2, 1, 2, 3)
  assert.ok(Buffer.isBuffer(enlarged))
  assert.equal(enlarged.length, 2 * 3 * 4)
  for (let offset = 0; offset < enlarged.length; offset += row.length) {
    assert.ok(enlarged[offset] > 220)
    assert.ok(enlarged[offset + 6] > 220)
  }

  const copy = imaging.resize(source, 2, 1, 2, 1)
  assert.deepEqual(copy, row)
  copy.fill(0)
  assert.deepEqual(source, row)
}

function checkAvatar(imaging, svg) {
  const side = 18
  const center = Math.floor(side / 2)
  const flat = imaging.avatar(svg, side, false)
  const portrait = imaging.avatar(svg, side, true)
  for (const pixels of [flat, portrait]) {
    assert.ok(Buffer.isBuffer(pixels))
    assert.equal(pixels.length, side * side * 4)
    assert.equal(pixels[(center * side + center) * 4 + 3], 255)
  }
  assert.equal(flat[3], 255)
  assert.ok(flat[1] > 220)
  assert.ok(flat.at(-2) > 220)
  assert.equal(portrait[3], 0)
}

function checkBuffers(imaging, gif, svg) {
  assert.throws(() => imaging.decode(Uint8Array.from(gif), 2, 1), TypeError)
  assert.throws(() => imaging.resize(new DataView(new ArrayBuffer(4)), 1, 1, 1, 1), TypeError)
  assert.throws(() => imaging.clipboard(gif.toString("hex")), TypeError)
  assert.throws(() => imaging.avatar(Uint8Array.from(svg), 16, false), TypeError)
  assert.throws(() => imaging.clipboard(Buffer.alloc(0)), RangeError)

  const shared = Buffer.from(new SharedArrayBuffer(4))
  assert.throws(() => imaging.resize(shared, 1, 1, 1, 1), TypeError)
  const storage = new ArrayBuffer(4)
  const detached = Buffer.from(storage)
  storage.transfer()
  assert.throws(() => imaging.resize(detached, 1, 1, 1, 1), TypeError)
}

function checkArguments(imaging, gif, svg) {
  const pixel = Buffer.from([80, 20, 240, 255])
  assert.throws(() => imaging.avatar(svg, 16, 1), TypeError)
  assert.throws(() => imaging.decode(gif, 2), TypeError)
  assert.throws(() => imaging.resize(pixel, 1, 1, 1, 1, 1), TypeError)

  for (const width of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => imaging.decode(gif, width, 1), RangeError)
  }
  assert.throws(() => imaging.decode(gif, 2, "1"), TypeError)
  assert.throws(() => imaging.resize(pixel, 2 ** 32 + 1, 1, 1, 1), RangeError)
  assert.throws(() => imaging.resize(pixel, 1, 1, 2049, 1), RangeError)
  assert.throws(() => imaging.avatar(svg, 385, true), RangeError)

  const truncated = gif.subarray(0, 6)
  assert.throws(() => imaging.decode(truncated, 2, 1))
  assert.throws(() => imaging.clipboard(truncated))
  assert.throws(() => imaging.resize(pixel, 1, 2, 1, 1), RangeError)
  assert.throws(() => imaging.resize(Buffer.alloc(5), 1, 1, 1, 1), RangeError)
  assert.throws(() => imaging.avatar(Buffer.from("<invalid/>"), 16, false))
}
