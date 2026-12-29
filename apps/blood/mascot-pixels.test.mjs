import assert from "node:assert/strict"
import { test } from "node:test"

import { mascotPixels } from "./mascot-pixels.mjs"
import { renderSwatch } from "./mascots.mjs"

test("solid swatches keep their RGBA color inside a transparent square", async () => {
  const image = await renderSwatch(["#00FFFF"], 24)
  assert.equal(typeof image, "string")
  const pixel = pixels(Buffer.from(image, "base64"), 24)
  assert.equal(pixel(0, 0)[3], 0)
  assert.deepEqual(pixel(12, 12), [0, 255, 255, 255])
})

test("swatch stops run from top to bottom without portrait cropping", async () => {
  const image = await renderSwatch(["#ff0000", "#00ff00", "#0000ff"], 24)
  const pixel = pixels(Buffer.from(image, "base64"), 24)
  assert.ok(pixel(12, 2)[0] > 180)
  assert.ok(pixel(12, 12)[1] > 220)
  assert.ok(pixel(12, 21)[2] > 180)
})

test("swatches reject empty palettes, custom paint and nonnumeric dimensions", async () => {
  for (const colors of [[], Array(1), ["url(#fill)"], ["#ffffff", "red"], [["#ffffff"]]]) {
    await assert.rejects(renderSwatch(colors, 24), /Invalid mascot swatch/)
  }
  await assert.rejects(renderSwatch(["#ffffff"], "24px"), /Invalid mascot swatch/)
})

test("figures resize the whole square and preserve transparency", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">
    <rect width="24" height="24" fill="#ff0000"/>
  </svg>`)
  const pixel = pixels(await mascotPixels(svg, 24, false), 24)
  assert.deepEqual(pixel(2, 2), [255, 0, 0, 255])
  assert.equal(pixel(18, 6)[3], 0)
  assert.equal(pixel(6, 18)[3], 0)
})

test("portraits offset the crop over a circular light-to-dark background", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48">
    <rect x="18" y="10" width="12" height="6" fill="#00ff00"/>
  </svg>`)
  const pixel = pixels(await mascotPixels(svg, 36, true), 36)
  assert.equal(pixel(0, 0)[3], 0)
  assert.deepEqual(pixel(12, 8), [0, 255, 0, 255])
  assert.deepEqual(pixel(23, 13), [0, 255, 0, 255])
  assert.ok(pixel(11, 8)[0] > 220)
  assert.ok(pixel(23, 14)[0] > 220)
  assert.equal(pixel(18, 1)[3], 255)
  assert.equal(pixel(18, 34)[3], 255)
  assert.ok(pixel(18, 1)[0] > pixel(18, 34)[0])
})

test("18px portrait badges keep the center sample of each 3 by 3 block", async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72">
    <rect x="37" y="31" width="1" height="1" fill="#0000ff"/>
  </svg>`)
  const pixel = pixels(await mascotPixels(svg, 18, true), 18)
  assert.deepEqual(pixel(9, 9), [0, 0, 255, 255])
  assert.ok(pixel(10, 9)[0] > 220)
})

function pixels(data, side) {
  assert.ok(Buffer.isBuffer(data))
  assert.equal(data.length, side * side * 4)
  return (x, y) => {
    const start = (y * side + x) * 4
    return [...data.subarray(start, start + 4)]
  }
}
