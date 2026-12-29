import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { hash } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { comparePngs } from "./compare.mjs"
import { verifyTransition } from "./transition.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const canvas = { width: 20, height: 16, channels: 4 }
const times = [-2, 8, 18]
const movingPixel = (7 * canvas.width + 8) * canvas.channels

test("rounded corners and partial overlap pass but duplicate rectangles fail", async (t) => {
  const { manifest, check } = await frameFixture(t)
  const report = await check()
  assert.equal(report.ok, true, report.issues.join("\n"))
  assert.deepEqual(
    report.pairs.map((pair) => pair.alphaMismatches),
    [0, 0, 0]
  )
  assert.deepEqual(
    report.regions.map((region) => region.summary.activeOverlap),
    [1, 1]
  )

  manifest.regions[1].x = manifest.regions[0].x
  await assert.rejects(check(), /Duplicate region geometry for divider and pane/)
})

test("a one-level corner alpha change outside both phases fails on the last pair", async (t) => {
  const { check } = await frameFixture(t, (data, side, index) => {
    if (side === "candidate" && index === 2) data[data.length - 1] = 1
  })
  const report = await check()
  assert.equal(report.ok, false)
  assert.deepEqual(
    report.pairs.map((pair) => pair.alphaMismatches),
    [0, 0, 1]
  )
  assert.deepEqual(report.issues, ["frame 2 whole-frame alpha mismatches: 1"])
  for (const region of report.regions) {
    assert.equal(region.frames[2].changed, 0)
    assert.deepEqual(region.issues, [])
  }
})

test("matching holes, corner notches and overlong edges fail outside the phases", async (t) => {
  const { check } = await frameFixture(t, (data, side, index) => {
    if (index === 0) data[(8 * canvas.width + 16) * 4 + 3] = 0
    if (index === 1) data[(canvas.width + 3) * 4 + 3] = 254
    if (index === 2) {
      for (let x = 4; x <= 7; x++) data[x * 4 + 3] = 128
    }
  })
  const report = await check()
  assert.equal(report.ok, false)
  assert.deepEqual(
    report.pairs.map((pair) => pair.alphaMismatches),
    [0, 0, 0]
  )
  assert.deepEqual(report.issues, [
    "reference[0] must be opaque inside the window.",
    "candidate[0] must be opaque inside the window.",
    "reference[1] must be opaque inside the window.",
    "candidate[1] must be opaque inside the window.",
    "reference[2] must be opaque inside the window.",
    "candidate[2] must be opaque inside the window."
  ])
  assert.equal(report.regions[1].intervals[1].rateError, 0)
})

test("an interior alpha error counts once globally and in each overlapping region", async (t) => {
  const { check } = await frameFixture(t, (data, side, index) => {
    if (side === "candidate" && index === 1) data[movingPixel + 3] = 254
  })
  const report = await check()
  assert.equal(report.ok, false)
  assert.equal(report.pairs[1].alphaMismatches, 1)
  assert.deepEqual(report.pairs[1].issues, [
    "frame 1 whole-frame alpha mismatches: 1",
    "candidate[1] must be opaque inside the window."
  ])
  for (const region of report.regions) {
    assert.equal(region.frames[1].alphaMismatches, 1)
    assert.equal(region.frames[1].mae, 1 / 16)
    assert.equal(region.frames[2].changed, 0)
    assert.ok(region.issues.includes("frame 1 has 1 alpha mismatches"))
    assert.ok(report.issues.includes(`${region.name} frame 1 max 1 > 0`))
    assert.ok(region.intervals[1].rateError > 0)
  }
})

test("one moving pixel cannot rescue a near-blank frame on either side", async (t) => {
  const { check } = await frameFixture(t, (data, side, index) => {
    if (side === "reference" && index === 0) eraseStripe(data)
    if (side === "candidate" && index === 1) eraseStripe(data)
    if (index === 2) eraseStripe(data)
  })
  const report = await check()
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, [
    "reference[0] capture is blank.",
    "candidate[1] capture is blank.",
    "reference[2] capture is blank.",
    "candidate[2] capture is blank."
  ])
  for (const region of report.regions) {
    assert.deepEqual(region.issues, [])
    assert.equal(region.summary.relativeError, 0)
  }
})

test("static comparison rejects matching near-blank images despite corner colors", async () => {
  const data = pixels(0)
  eraseStripe(data)
  for (let i = 0; i < data.length; i += 8) data[i] = 254
  const png = await encode(data, canvas, 0)
  const { report } = await comparePngs(png, png, staticFixture(png, canvas, 1))
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, ["Swift capture is blank.", "Blood capture is blank."])
  assert.equal(report.raw.changed, 0)
})

test("static comparison enforces the scaled corner cap and exact alpha within it", async () => {
  const size = { width: 132, height: 132, channels: 4 }
  const data = Buffer.alloc(size.width * size.height * 4, 255)
  data.fill(Buffer.from([0, 0, 0, 255]), data.length / 2)
  for (let x = 0; x < 64; x++) data[x * 4 + 3] = 128
  const png = await encode(data, size, 0)
  const fixture = staticFixture(png, size, 2)
  const { report } = await comparePngs(png, png, fixture)
  assert.equal(report.ok, true, report.issues.join("\n"))

  data[3] = 127
  const mismatch = await encode(data, size, 0)
  await assert.rejects(comparePngs(png, mismatch, fixture), /Alpha must match exactly/)

  data[64 * 4 + 3] = 128
  const beyond = await encode(data, size, 0)
  await assert.rejects(comparePngs(beyond, beyond, staticFixture(beyond, size, 2)), /opaque inside/)
})

function staticFixture(png, { width, height }, scale) {
  const limits = { mae: 0, changed: 0, changedPercent: 0, max: 0, p99: 0 }
  const budgets = { raw: limits, nonIcon: limits }
  return {
    reviewed: true,
    reference: { width, height, sha256: hash("sha256", png) },
    scale,
    slots: [],
    regions: [{ name: "pane", x: 6, y: 6, width: 4, height: 4, budgets }],
    budgets
  }
}

async function frameFixture(t, edit) {
  const directory = await mkdtemp(join(tmpdir(), "blood-transition-frames-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "manifest.json")
  const manifest = {
    reviewed: true,
    event: "split.trailing",
    scale: 1,
    maxGapMs: 10,
    maxSkewMs: 0,
    reference: {
      sourceId: "swift",
      buildId: "swift-build",
      width: canvas.width,
      height: canvas.height,
      requiredRegions: ["divider", "pane"],
      frames: await sequence(directory, "reference", edit)
    },
    candidate: {
      sourceId: "blood",
      buildId: "blood-build",
      frames: await sequence(directory, "candidate", edit)
    },
    regions: [phase("divider", 6), phase("pane", 8)]
  }
  return {
    manifest,
    check: async () => {
      await writeFile(path, JSON.stringify(manifest))
      return verifyTransition(path)
    }
  }
}

function phase(name, x) {
  return {
    name,
    x,
    y: 6,
    width: 4,
    height: 4,
    raw: { mae: 0, max: 0, changedPercent: 0 },
    motion: {
      expected: true,
      activeRate: 0,
      maxRateError: 0,
      maxRelativeError: 0,
      maxOnsetMs: 0,
      minOverlap: 1
    }
  }
}

async function sequence(directory, side, edit) {
  const frames = []
  const compression = side === "reference" ? 0 : 9
  for (const [index, atMs] of times.entries()) {
    const data = pixels(index)
    edit?.(data, side, index)
    const png = await encode(data, canvas, compression)
    const path = `${side}-${index}.png`
    await writeFile(join(directory, path), png)
    const frame = { path, atMs }
    if (side === "reference") frame.sha256 = hash("sha256", png)
    frames.push(frame)
  }
  return frames
}

function pixels(index) {
  const { width, height, channels } = canvas
  const data = Buffer.alloc(width * height * channels, 255)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * channels
      const alpha = cornerAlpha(x, y)
      data[offset + 3] = alpha
      if (alpha < 255 || x === 4) data[offset] = 0
    }
  }
  data[movingPixel] = index * 60
  return data
}

function cornerAlpha(x, y) {
  const radius = 4
  const dx = Math.min(x, canvas.width - 1 - x)
  const dy = Math.min(y, canvas.height - 1 - y)
  const distance = Math.hypot(Math.max(0, radius - dx - 0.5), Math.max(0, radius - dy - 0.5))
  const coverage = Math.max(0, Math.min(1, radius + 0.5 - distance))
  return Math.round(coverage * 255)
}

function eraseStripe(data) {
  for (let y = 0; y < canvas.height; y++) data[(y * canvas.width + 4) * 4] = 255
}

function encode(data, raw, compressionLevel) {
  return sharp(data, { raw }).png({ compressionLevel }).toBuffer()
}
