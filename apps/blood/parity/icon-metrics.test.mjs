import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { test } from "node:test"

import { measureIcon, measureLayers } from "./icon-metrics.mjs"

const slot = Object.freeze({ name: "toolbar", x: 4, y: 3, width: 18, height: 16 })
const paper = [20, 24, 28]
const ink = [224, 228, 232]
const black = [0, 0, 0]
const white = [255, 255, 255]
const yellow = [255, 255, 0]

test("an outline and a plus can have equal visual weight and placement at different scales", () => {
  for (const scale of [1, 2, 3]) {
    const frame = block(scale)
    paint(frame, scale, 9, 8, 8, 6, paper)
    const plus = canvas(scale)
    paint(plus, scale, 12, 7, 2, 8)
    paint(plus, scale, 8, 10, 10, 2)

    const result = measureIcon(frame, plus, slot, scale)
    assert.equal(result.ok, true, result.issues.join(", "))
    for (const metrics of [result.reference, result.candidate]) {
      assert.equal(metrics.width, 10)
      assert.equal(metrics.height, 8)
      assert.deepEqual(metrics.center, { x: 13, y: 11 })
      assert.deepEqual(metrics.centroid, { x: 13, y: 11 })
      assert.equal(metrics.inkArea, 32)
      assert.equal(metrics.visualWeight, 25.6)
      assert.equal(metrics.contrast, 204)
      assert.deepEqual(metrics.tint, ink)
    }
  }
})

test("antialiasing adds fractional weight without extending the outline through faint fringes", () => {
  const candidate = block(2)
  paint(candidate, 2, 7.5, 7, 0.5, 8, [40, 44, 48])
  paint(candidate, 2, 18, 7, 0.5, 8, [40, 44, 48])
  paint(candidate, 2, 4, 3, 0.5, 0.5)
  const result = measureIcon(block(2), candidate, slot, 2)

  assert.equal(result.ok, true, result.issues.join(", "))
  assert.deepEqual(result.candidate.background, paper)
  assert.equal(result.candidate.width, 10)
  assert.ok(Math.abs(result.candidate.inkArea - (80 + 160 / 204)) < 1e-9)
  assert.equal(result.candidate.spill, false)
})

test("partially covered edges of a black glyph do not introduce a gray tint", () => {
  const glyph = { width: 5, color: black, background: white }
  const candidate = block(1, glyph)
  for (const x of [8, 12]) paint(candidate, 1, x, 7, 1, 8, [96, 96, 96])

  const result = measureIcon(block(1, glyph), candidate, slot, 1)
  assert.equal(result.ok, true, result.issues.join(", "))
})

test("a half point offset passes but larger center shifts fail", () => {
  const reference = block(2)
  const offset = measureIcon(reference, block(2, { x: 8.5 }), slot, 2)
  assert.equal(offset.ok, true)
  assert.equal(offset.candidate.center.x, 13.5)

  for (const shift of [{ x: 9 }, { y: 6 }]) {
    const shifted = measureIcon(reference, block(2, shift), slot, 2)
    assertFailure(shifted, /center/)
    assert.equal(shifted.issues.length, 1)
  }

  const extra = measureIcon(block(3), block(3, { x: 8 + 2 / 3 }), slot, 3)
  assertFailure(extra, /center/)
  assert.equal(extra.issues.length, 1)
})

test("ink in the adjacent slot cannot replace a missing icon", () => {
  const adjacent = { ...slot, name: "neighbor", x: 22 }
  const reference = block(1)
  const candidate = block(1, { x: 26 })
  paint(candidate, 1, 8, 7, 1, 1)
  paint(candidate, 1, 12, 10, 2, 4, [30, 34, 38])

  const first = measureIcon(reference, candidate, slot, 1)
  assertFailure(first, /toolbar candidate is missing/)
  assert.equal(first.candidate.center, null)
  assert.equal(first.candidate.visualWeight, 0)

  const second = measureIcon(reference, candidate, adjacent, 1)
  assertFailure(second, /neighbor reference is missing/)
  assert.deepEqual(second.candidate.center, { x: 31, y: 11 })
})

test("neither two empty slots nor an unreliable reference ring establish parity", () => {
  const blank = measureIcon(canvas(1), canvas(1), slot, 1)
  assertFailure(blank, /reference is missing/)
  assertFailure(blank, /candidate is missing/)

  const textured = block(1)
  paint(textured, 1, 4, 3, 18, 1, [42, 46, 50])
  const result = measureIcon(textured, block(1), slot, 1)
  assertFailure(result, /reference has an unreliable background/)
  assert.equal(result.candidate.cleanBackground, true)
})

test("a margin spill fails on its own and a clipped stroke also fails the width check", () => {
  const reference = block(2, { x: 5 })
  const spill = measureIcon(reference, block(2, { x: 4.5 }), slot, 2)
  assertFailure(spill, /candidate ink spills/)
  assert.deepEqual(spill.candidate.cropEdges, [])
  assert.equal(spill.issues.length, 1)

  const clipped = measureIcon(reference, block(2, { x: 3, width: 12 }), slot, 2)
  assertFailure(clipped, /candidate ink spills/)
  assertFailure(clipped, /candidate touches crop edge left/)
  assertFailure(clipped, /width/)
  assert.deepEqual(clipped.candidate.cropEdges, ["left"])
  assert.equal(clipped.candidate.width, 11)
  assert.equal(clipped.issues.length, 3)
})

test("wrong tint fails even at equal peak contrast and channel weight", () => {
  const red = block(1, { color: [224, 24, 28] })
  const blue = block(1, { color: [20, 24, 232] })
  const result = measureIcon(red, blue, slot, 1)

  assertFailure(result, /tint differs/)
  assertFailure(result, /integrated luminance contrast/)
  assertFailure(result, /tint distribution/)
  assert.equal(result.issues.length, 3)
  assert.equal(result.candidate.contrast, 204)
})

test("recoloring 28% of a black glyph yellow fails both luminance and color checks", () => {
  const glyph = { y: 6, height: 10, color: black, background: white }
  const candidate = block(1, glyph)
  paint(candidate, 1, 9, 9, 7, 4, yellow)

  const result = measureIcon(block(1, glyph), candidate, slot, 1)
  assertFailure(result, /integrated luminance contrast/)
  assertFailure(result, /tint distribution/)
  assert.equal(result.issues.length, 2)
  assert.deepEqual(result.candidate.tint, black)
  assert.equal(result.candidate.contrast, 255)
  assert.equal(result.candidate.visualWeight, 100)
})

test("red and green strokes can move but mixing them into yellow fails at equal channel totals", () => {
  const glyph = { color: black, background: white }
  const red = [255, 0, 0]
  const green = [0, 255, 0]
  const reference = block(1, glyph)
  paint(reference, 1, 8, 7, 2, 8, red)
  paint(reference, 1, 16, 7, 2, 8, green)

  const horizontal = block(1, glyph)
  paint(horizontal, 1, 9, 7, 8, 2, red)
  paint(horizontal, 1, 9, 13, 8, 2, green)
  const moved = measureIcon(reference, horizontal, slot, 1)
  assert.equal(moved.ok, true, moved.issues.join(", "))

  const candidate = block(1, glyph)
  paint(candidate, 1, 12, 7, 2, 8, yellow)
  const result = measureIcon(reference, candidate, slot, 1)
  assertFailure(result, /tint distribution/)
  assert.equal(result.issues.length, 1)
})

test("partial dimming can lose too much luminance within the channel weight tolerance", () => {
  const glyph = { color: white, background: black }
  const candidate = block(1, glyph)
  paint(candidate, 1, 11, 7, 4, 8, [128, 128, 128])

  const result = measureIcon(block(1, glyph), candidate, slot, 1)
  assertFailure(result, /integrated luminance contrast/)
  assert.equal(result.issues.length, 1)
})

test("a background change can reduce contrast without changing the foreground tint", () => {
  const candidate = block(1, { background: [48, 52, 56] })
  const result = measureIcon(block(1), candidate, slot, 1)

  assertFailure(result, /contrast/)
  assert.equal(result.candidate.contrast, 176)
  assert.equal(result.issues.length, 1)
})

test("a subtle dark glyph on a light surface also has a relative contrast limit", () => {
  const reference = block(1, { background: ink, color: [184, 188, 192] })
  const candidate = block(1, { background: ink, color: [191, 195, 199] })
  const result = measureIcon(reference, candidate, slot, 1)

  assertFailure(result, /contrast/)
  assert.equal(result.reference.contrast, 40)
  assert.equal(result.candidate.contrast, 33)
  assert.equal(result.issues.length, 1)
})

test("independent width and height changes fail even when ink area is preserved", () => {
  const candidate = block(2, { x: 9, y: 6, width: 8, height: 10 })
  const result = measureIcon(block(2), candidate, slot, 2)

  assertFailure(result, /width/)
  assertFailure(result, /height/)
  assert.equal(result.issues.length, 2)
})

test("a single physical pixel of extra or missing spacing fails at equal ink weight", () => {
  for (const scale of [1, 2, 3]) {
    const stroke = { width: 2, height: 2 }
    const reference = block(scale, stroke)
    paint(reference, scale, 16, 13, 2, 2)

    for (const [dx, dy, reason] of [
      [1, 0, /width/],
      [0, -1, /height/]
    ]) {
      const candidate = block(scale, stroke)
      paint(candidate, 1, 16 * scale + dx, 13 * scale + dy, 2 * scale, 2 * scale)

      const result = measureIcon(reference, candidate, slot, scale)
      assertFailure(result, reason)
      assert.equal(result.issues.length, 1)
      assert.equal(result.candidate.inkArea, 8)
    }
  }
})

test("a hollow icon is too light even with the same outer bounds and tint", () => {
  const candidate = block(1)
  paint(candidate, 1, 9, 8, 8, 6, paper)
  const result = measureIcon(block(1), candidate, slot, 1)

  assertFailure(result, /visual weight/)
  assert.equal(result.candidate.inkArea, 32)
})

test("redistributing ink between disconnected strokes can move the optical center alone", () => {
  const reference = block(1, { width: 2 })
  paint(reference, 1, 17, 7, 1, 8)
  const candidate = block(1, { width: 1 })
  paint(candidate, 1, 16, 7, 2, 8)
  const result = measureIcon(reference, candidate, slot, 1)

  assertFailure(result, /centroid/)
  assert.equal(result.issues.length, 1)
})

test("reversing the bright diagonal cannot reuse the approved Blood artwork", () => {
  const bright = [230, 230, 230]
  const faint = [39, 39, 39]
  const swift = diagonals([229, 229, 229], faint)
  const approved = measureLayers(swift, diagonals(bright, faint), slot, 1)
  const reversed = measureLayers(swift, diagonals(faint, bright), slot, 1)
  assert.equal(approved.result.ok, true, approved.result.issues.join(", "))

  for (const { result } of [approved, reversed]) {
    assert.equal(result.candidate.missing, false)
    assert.equal(result.candidate.contrast, 200)
    assert.deepEqual(result.candidate.centroid, { x: 13, y: 11 })
  }

  const reusesApproval = reversed.result.ok && approved.target.equals(reversed.target)
  assert.equal(reusesApproval, false, "opposite diagonals share a passing pin")
})

test("the approved layer distinguishes equal-strength changes in stroke color", () => {
  const a = [230, 30, 30]
  const b = [30, 30, 230]
  const original = diagonals(a, b)
  const approved = measureLayers(original, original, slot, 1)
  const swapped = measureLayers(original, diagonals(b, a), slot, 1)
  assert.equal(approved.result.ok, true, approved.result.issues.join(", "))
  assert.notDeepEqual(swapped.target, approved.target)
})

function diagonals(descending, ascending) {
  const image = canvas(1, [30, 30, 30])
  for (let i = 0; i < 8; i++) {
    paint(image, 1, 9 + i, 7 + i, 1, 1, descending)
    paint(image, 1, 16 - i, 7 + i, 1, 1, ascending)
  }
  return image
}

test("invalid inputs cannot silently move, round or truncate a slot", () => {
  const image = block(1)
  for (const scale of [0, -1, 1.5]) {
    assert.throws(() => measureIcon(image, image, slot, scale), /scale/)
  }
  for (const invalid of [{ x: -1 }, { width: 1 }, { y: 2.5 }, { x: 30 }]) {
    assert.throws(() => measureIcon(image, image, { ...slot, ...invalid }, 1), /slot/)
  }
  const cropped = canvas(1)
  cropped.data = cropped.data.subarray(4)
  assert.throws(() => measureIcon(image, cropped, slot, 1), /RGBA/)
  const transparent = canvas(1)
  transparent.data[(slot.y * transparent.width + slot.x) * 4 + 3] = 0
  assert.throws(() => measureIcon(image, transparent, slot, 1), /opaque/)
})

function assertFailure(result, pattern) {
  assert.equal(result.ok, false)
  assert.match(result.issues.join("\n"), pattern)
}

function canvas(scale, background = paper) {
  const width = 40 * scale
  const height = 22 * scale
  const data = Buffer.alloc(width * height * 4, Buffer.from([...background, 255]))
  return { width, height, channels: 4, data }
}

function block(scale, { x = 8, y = 7, width = 10, height = 8, color = ink, background } = {}) {
  const image = canvas(scale, background)
  paint(image, scale, x, y, width, height, color)
  return image
}

function paint(image, scale, x, y, width, height, color = ink) {
  const rgba = Buffer.from([...color, 255])
  for (let row = y * scale; row < (y + height) * scale; row++) {
    const start = (row * image.width + x * scale) * 4
    image.data.fill(rgba, start, start + width * scale * 4)
  }
}
