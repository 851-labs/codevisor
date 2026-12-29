import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { hash } from "node:crypto"
import { createRequire } from "node:module"
import { test } from "node:test"

import { comparePngs, validateFixture } from "./compare.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const shape = ["111111", "110011", "110011", "110011", "110011", "111111"]
const variant = ["111111", "111111", "100001", "100001", "111111", "111111"]
const slot = { name: "tool", x: 12, y: 17, width: 10, height: 10 }

function bitmap(rows, scale) {
  const layer = Buffer.alloc(100 * scale ** 2)
  for (let y = 0; y < 6 * scale; y++) {
    for (let x = 0; x < 6 * scale; x++) {
      layer[(2 * scale + y) * 10 * scale + 2 * scale + x] = Number(
        rows[Math.floor(y / scale)][Math.floor(x / scale)]
      )
    }
  }
  return layer
}

async function frame(rows, scale, center) {
  const width = 100 * scale
  const data = Buffer.alloc(width * width * 3, 255)
  data.fill(192, 0, width * 3 * 2 * scale)
  const ink = bitmap(rows, scale)
  const side = 10 * scale
  for (let i = 0; i < ink.length; i++) {
    const x = i % side
    const y = Math.floor(i / side)
    const middle = [x, y].every((d) => d >= 4 * scale && d < 6 * scale)
    const value = middle ? center : 255 * (1 - ink[i])
    const start = 3 * ((slot.y * scale + y) * width + slot.x * scale + x)
    data.fill(value, start, start + 3)
  }
  return sharp(data, { raw: { width, height: width, channels: 3 } })
    .png()
    .toBuffer()
}

async function setup(scale) {
  const swift = await frame(shape, scale, 255)
  const reference = { width: 100 * scale, height: 100 * scale, sha256: hash("sha256", swift) }
  const raw = { mae: 40, changed: 12 * scale ** 2, changedPercent: 12, max: 255, p99: 255 }
  const budgets = { raw, nonIcon: { mae: 0, changed: 0, changedPercent: 0, max: 0, p99: 0 } }
  const regions = [{ ...slot, name: "button", budgets }]
  const fixture = { reviewed: true, scale, reference, regions, budgets, slots: [{ ...slot }] }
  return { swift, fixture }
}

for (const scale of [1, 2]) {
  for (const center of [247, 0]) {
    test(`background and unreviewed strokes inside a hollow icon remain visible at ${scale}x, RGB ${center}`, async () => {
      const { swift, fixture } = await setup(scale)
      const { report } = await comparePngs(swift, await frame(shape, scale, center), fixture)
      assert.equal(report.ok, false)
      assert.equal(report.raw.changed, 4 * scale ** 2)
      assert.equal(report.nonIcon.changed, report.raw.changed)
      assert.equal(report.regions[0].nonIcon.changed, report.raw.changed)
      assert.equal(report.excludedPixels, 28 * scale ** 2)
    })
  }

  test(`shape changes need review and the approved mask cannot suppress its background at ${scale}x`, async () => {
    const { swift, fixture } = await setup(scale)
    const candidate = await frame(variant, scale, 255)
    const ordinary = (await comparePngs(swift, candidate, fixture)).report
    assert.equal(ordinary.ok, false)
    assert.equal(ordinary.nonIcon.changed, 8 * scale ** 2)
    const approvedInk = bitmap(variant, scale)
    fixture.slots[0].artworkSha256 = hash("sha256", approvedInk)
    const stale = (await comparePngs(swift, candidate, fixture)).report
    assert.equal(stale.ok, false)
    assert.equal(stale.excludedPixels, 0)
    assert.match(stale.icons[0].issues.join(" "), /artwork/)
    const layer = Buffer.alloc(approvedInk.length * 4)
    for (const [i, ink] of approvedInk.entries()) layer[i * 4] = ink * 255
    const stamp = hash("sha256", layer)
    assert.equal(ordinary.icons[0].artworkSha256, stamp)
    fixture.slots[0].artworkSha256 = stamp
    const approved = (await comparePngs(swift, candidate, fixture)).report
    assert.equal(approved.ok, true, approved.issues.join("\n"))
    assert.equal(approved.nonIcon.changed, 0)
    const shade = (await comparePngs(swift, await frame(variant, scale, 247), fixture)).report
    assert.equal(shade.ok, false)
    assert.equal(shade.nonIcon.changed, 4 * scale ** 2)
    assert.equal(shade.excludedPixels, approved.excludedPixels)
    const changed = (await comparePngs(swift, swift, fixture)).report
    assert.equal(changed.ok, false)
    assert.equal(changed.excludedPixels, 0)
    assert.match(changed.icons[0].issues.join(" "), /artwork/)
  })
}

test("only an explicit reviewed lowercase digest can extend exclusion to a replacement", async () => {
  const { fixture } = await setup(1)
  for (const value of [
    undefined,
    null,
    42,
    "a",
    "A".repeat(64),
    "ab".repeat(33),
    ["ab".repeat(32)]
  ]) {
    fixture.slots[0].artworkSha256 = value
    assert.throws(() => validateFixture(fixture), /artworkSha256/)
  }
})
