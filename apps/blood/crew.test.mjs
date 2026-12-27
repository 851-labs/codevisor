import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { test } from "node:test"

import { botCrew } from "./crew.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const catalog = new URL(
  "../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/BotsEmptyCrew.xcassets/",
  import.meta.url
)
const width = 608
const height = 304
const channels = 4

test("the crew is 608 by 304 straight RGBA8 with transparent corners", async () => {
  const pixels = await botCrew()
  assert.ok(pixels instanceof Uint8Array)
  assert.equal(pixels.byteLength, width * height * channels)

  for (const x of [0, width - 1]) {
    for (const y of [0, height - 1]) assert.equal(pixel(pixels, width, x, y)[3], 0)
  }
  assert.ok(pixels.some(isStraightEdge), "a translucent edge retains color above its alpha")
})

test("the three Swift figures are bottom-aligned at their 2x positions", async () => {
  const pixels = await botCrew()
  await checkCenterColumn(pixels, "left", 116, 232)
  await checkCenterColumn(pixels, "leader", 304, 304)
  await checkCenterColumn(pixels, "right", 492, 232)
})

function isStraightEdge(alpha, index, pixels) {
  return index % channels === 3 && alpha > 0 && pixels[index - 3] > alpha
}

async function checkCenterColumn(pixels, member, center, side) {
  const name = `bots-empty-crew-${member}`
  const png = await readFile(new URL(`${name}.imageset/${name}.png`, catalog))
  const source = await sharp(png).resize(side).raw().toBuffer()

  for (let y = 0; y < side; y++) {
    const expected = pixel(source, side, side / 2, y)
    const actual = pixel(pixels, width, center, height - side + y)
    if (expected[3] === 255) assert.deepEqual(actual, expected, `${member} at row ${y}`)
    if (expected[3] === 0) assert.equal(actual[3], 0, `${member} at row ${y}`)
  }
}

function pixel(pixels, stride, x, y) {
  const offset = (y * stride + x) * channels
  return Array.from(pixels.subarray(offset, offset + channels))
}
