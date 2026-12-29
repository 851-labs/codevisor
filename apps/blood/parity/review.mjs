import { hash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"

import { comparePngs, validateFixture } from "./compare.mjs"
import { readJson } from "./evidence-input.mjs"
import { measureTransition } from "./transition.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const sides = ["reference", "candidate"]
const channels = 4
const maxElapsedMs = 30_000
const minQuietMs = 50
const minQuietIntervals = 2
const maxQuietRate = 0.01
const maxQuietDelta = 2

export async function reviewTransition(path) {
  const directory = dirname(resolve(path))
  const review = await readJson(path)
  validateReview(review)
  const manifestPath = resolve(directory, review.manifest.path)
  const manifest = await readJson(manifestPath, review.manifest.sha256)
  const transition = await measureTransition(manifest, dirname(manifestPath))
  if (review.scale !== transition.scale)
    throw new Error("Review scale differs from transition scale.")

  const issues = [...transition.issues]
  const quiet = checkTiming(review, transition.pairs, transition.regions, issues)
  const fixtures = await loadFixtures(directory, review, transition)
  const inputs = { directory: dirname(manifestPath), manifest, transition, fixtures }
  const checkpoints = await inspectFrames(inputs, quiet, issues)

  const manifestSha256 = review.manifest.sha256
  const ok = transition.ok && checkpoints.every(({ report }) => report.ok) && !issues.length
  return { ok, issues, manifestSha256, transition, quiet, checkpoints }
}

function validateReview(review) {
  fields(review, "review", [
    "reviewed",
    "manifest",
    "scale",
    "minDurationMs",
    "quiet",
    "requiredIcons",
    "checkpoints"
  ])
  if (review.reviewed !== true) throw new Error("Expected an independently reviewed plan.")
  fields(review.manifest, "manifest", ["path", "sha256"])
  validatePin(review.manifest, "manifest")
  limit(review.minDurationMs, 1, maxElapsedMs, "minDurationMs")
  fields(review.quiet, "quiet", ["fromIndex", "minMs", "maxRate", "maxDelta"])
  limit(review.quiet.minMs, minQuietMs, maxElapsedMs, "quiet.minMs")
  limit(review.quiet.maxRate, 0, maxQuietRate, "quiet.maxRate")
  limit(review.quiet.maxDelta, 0, maxQuietDelta, "quiet.maxDelta")
  validateIcons(review.requiredIcons)
  validateCheckpoints(review.checkpoints)
}

function fields(value, name, keys) {
  const record = value !== null && typeof value === "object" && !Array.isArray(value)
  if (!record) throw new Error(`Expected a ${name} object.`)
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`Missing ${name}.${key}.`)
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`Unknown ${name}.${key}.`)
  }
}

function limit(value, min, max, name) {
  const valid = Number.isFinite(value) && value >= min && value <= max
  if (!valid) throw new Error(`Expected ${name} between ${min} and ${max}.`)
}

function label(value) {
  return typeof value === "string" && value.length > 0 && value.trim() === value
}

function validatePin({ path, sha256 }, name) {
  if (!label(path)) throw new Error(`Invalid ${name}.path.`)
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
    throw new Error(`Invalid ${name}.sha256.`)
}

function validateIcons(icons) {
  if (!Array.isArray(icons) || !icons.length) throw new Error("Expected nonempty requiredIcons.")
  const names = new Set()
  for (const icon of icons) {
    fields(icon, "icon", ["name", "region"])
    if (!label(icon.name) || !label(icon.region)) throw new Error("Invalid required icon.")
    if (names.has(icon.name)) throw new Error(`Duplicate required icon ${icon.name}.`)
    names.add(icon.name)
  }
}

function validateCheckpoints(checkpoints) {
  if (!Array.isArray(checkpoints) || checkpoints.length < 3)
    throw new Error("Expected baseline, moving and settled checkpoints.")
  let previous = -1
  for (const point of checkpoints) {
    fields(point, "checkpoint", ["index", "path", "sha256"])
    validatePin(point, "checkpoint")
    if (!Number.isSafeInteger(point.index) || point.index <= previous)
      throw new Error("Expected strictly increasing integer checkpoint indices.")
    previous = point.index
  }
}

function checkTiming({ quiet, minDurationMs, checkpoints }, pairs, regions, issues) {
  const { fromIndex } = quiet
  const last = pairs.length - 1
  if (checkpoints[0].index !== 0 || checkpoints.at(-1).index !== last)
    throw new Error("Checkpoints must include frame zero and the final frame.")
  if (!Number.isSafeInteger(fromIndex) || fromIndex < 2 || last - fromIndex < minQuietIntervals)
    throw new Error("quiet.fromIndex must leave at least two motion and two quiet intervals.")

  const movers = regions.filter((region) => region.motion.expected)
  checkMoving(checkpoints.slice(1, -1), movers, fromIndex, issues)
  const result = { ...quiet, minDurationMs }
  for (const side of sides) {
    const startMs = pairs[fromIndex][`${side}Ms`]
    const endMs = pairs[last][`${side}Ms`]
    const elapsedMs = endMs - startMs
    if (startMs < minDurationMs) issues.push(`${side} tail starts before minDurationMs.`)
    if (elapsedMs < quiet.minMs) issues.push(`${side} quiet tail spans only ${elapsedMs} ms.`)
    const rates = regions.map((region) => quietRates(region, side, quiet, issues))
    result[side] = { startMs, endMs, elapsedMs, regions: rates }
  }
  return result
}

function checkMoving(points, movers, fromIndex, issues) {
  const missing = new Set(movers.map(({ name }) => name))
  for (const { index } of points) {
    if (index >= fromIndex) throw new Error(`Moving checkpoint ${index} must precede the tail.`)
    const active = movers.filter(
      ({ intervals }) =>
        jointlyActive(intervals[index - 1]) && intervals.slice(index, fromIndex).some(jointlyActive)
    )
    if (!active.length) issues.push(`Checkpoint ${index} lacks intermediate motion on both sides.`)
    for (const region of active) missing.delete(region.name)
  }
  for (const name of missing) issues.push(`${name} needs a moving checkpoint.`)
}

function jointlyActive({ reference, candidate }) {
  if (!reference.active || !candidate.active) return false
  const start = Math.max(0, reference.startMs, candidate.startMs)
  return Math.min(reference.endMs, candidate.endMs) > start
}

function quietRates({ name, intervals }, side, quiet, issues) {
  const tail = intervals.slice(quiet.fromIndex).map((step) => step[side])
  const peakRate = Math.max(...tail.map(({ rate }) => rate))
  if (tail.some(({ active }) => active) || peakRate > quiet.maxRate)
    issues.push(`${name} ${side} still moving in quiet tail (peak rate ${peakRate}).`)
  return { name, peakRate, peakDelta: 0 }
}

async function loadFixtures(directory, review, transition) {
  const fixtures = new Map()
  for (const point of review.checkpoints) {
    const fixture = await readJson(resolve(directory, point.path), point.sha256)
    validateFixture(fixture)
    const pair = transition.pairs[point.index]
    const { reference, scale } = fixture
    if (scale !== transition.scale) throw new Error(`Checkpoint ${point.index} scale mismatch.`)
    if (reference.width !== transition.width || reference.height !== transition.height)
      throw new Error(`Checkpoint ${point.index} dimension mismatch.`)
    if (reference.sha256 !== pair.referenceSha256)
      throw new Error(`Checkpoint ${point.index} reference SHA256 mismatch.`)
    checkControls(fixture, transition.regions, review.requiredIcons)
    fixtures.set(point.index, { fixture, sha256: point.sha256 })
  }
  return fixtures
}

function checkControls(fixture, regions, icons) {
  const controls = new Map(fixture.regions.map((region) => [region.name, region]))
  if (controls.size !== regions.length) throw new Error("Expected the full transition region set.")
  for (const region of regions) {
    const control = controls.get(region.name)
    const same = ["x", "y", "width", "height"].every((key) => control?.[key] === region[key])
    if (!same) throw new Error(`Missing or different geometry for ${region.name}.`)
  }

  if (fixture.slots.length !== icons.length) throw new Error("Expected the full required icon set.")
  for (const { name, region } of icons) {
    const slot = fixture.slots.find((item) => item.name === name)
    if (!slot?.artworkSha256) throw new Error(`Missing pinned artwork for ${name}.`)
    const control = controls.get(region)
    if (!control || !contains(control, slot)) throw new Error(`${name} outside region ${region}.`)
  }
}

function contains(region, slot) {
  const insideX = slot.x >= region.x && slot.x + slot.width <= region.x + region.width
  const insideY = slot.y >= region.y && slot.y + slot.height <= region.y + region.height
  return insideX && insideY
}

async function inspectFrames(inputs, quiet, issues) {
  const { transition, fixtures } = inputs
  const stationary = transition.regions.some((region) => !region.motion.expected)
  let baseline
  const checkpoints = []
  let anchor
  let identical = true
  for (const pair of transition.pairs) {
    const bytes = await readPair(inputs, pair)
    const point = fixtures.get(pair.index)
    if (point) {
      const result = await compareCheckpoint(point, pair, bytes, issues)
      checkpoints.push(result)
      if (result.report.raw.changed) identical = false
    }

    const inTail = pair.index >= quiet.fromIndex
    const checkCopy = identical && !point && pair.referenceSha256 !== pair.candidateSha256
    if (!stationary && !inTail && !checkCopy) continue
    const pixels = await decodePair(bytes, transition)
    if (!pixels.reference.equals(pixels.candidate)) identical = false
    if (stationary) baseline ??= pixels
    if (inTail) anchor ??= pixels
    measureDrift(transition, baseline, anchor, pixels, quiet)
  }
  if (identical) issues.push("The entire decoded sequence is identical across sources.")
  checkDrift(quiet, issues)
  return checkpoints
}

async function readPair({ directory, manifest }, pair) {
  const bytes = {}
  for (const side of sides) {
    const frame = manifest[side].frames[pair.index]
    bytes[side] = await readFile(resolve(directory, frame.path))
    if (hash("sha256", bytes[side]) !== pair[`${side}Sha256`])
      throw new Error(`${side}[${pair.index}] bytes differ from transition.`)
  }
  return bytes
}

async function compareCheckpoint({ fixture, sha256 }, pair, bytes, issues) {
  const { report } = await comparePngs(bytes.reference, bytes.candidate, fixture)
  const sameReference = report.reference.sha256 === pair.referenceSha256
  const sameCandidate = report.candidateSha256 === pair.candidateSha256
  if (!sameReference || !sameCandidate) throw new Error(`Checkpoint ${pair.index} changed.`)
  for (const issue of report.issues) issues.push(`Checkpoint ${pair.index}: ${issue}`)
  return { index: pair.index, fixtureSha256: sha256, report }
}

async function decodePair(bytes, { width, height }) {
  const pixels = {}
  for (const side of sides) {
    const image = sharp(bytes[side], { limitInputPixels: width * height, failOn: "warning" })
    pixels[side] = await image.toColourspace("srgb").ensureAlpha().raw().toBuffer()
  }
  return pixels
}

function measureDrift(transition, baseline, anchor, pixels, quiet) {
  for (const side of sides) {
    for (const [index, region] of transition.regions.entries()) {
      const result = quiet[side].regions[index]
      const measure = (sample) => measurePeakDelta(transition, region, sample[side], pixels[side])
      if (!region.motion.expected)
        result.stationaryDelta = Math.max(result.stationaryDelta ?? 0, measure(baseline))
      if (anchor) result.peakDelta = Math.max(result.peakDelta, measure(anchor))
    }
  }
}

function measurePeakDelta({ width, scale }, region, anchor, pixels) {
  const rowBytes = region.width * scale * channels
  let peak = 0
  for (let y = region.y * scale; y < (region.y + region.height) * scale; y++) {
    const start = (y * width + region.x * scale) * channels
    for (let i = start; i < start + rowBytes; i++)
      peak = Math.max(peak, Math.abs(anchor[i] - pixels[i]))
  }
  return peak
}

function checkDrift(quiet, issues) {
  for (const side of sides) {
    for (const { name, peakDelta, stationaryDelta } of quiet[side].regions) {
      if (peakDelta > quiet.maxDelta)
        issues.push(`${name} ${side} quiet tail drift ${peakDelta} > ${quiet.maxDelta}.`)
      else if (stationaryDelta > quiet.maxDelta)
        issues.push(`${name} ${side} stationary drift ${stationaryDelta} > ${quiet.maxDelta}.`)
    }
  }
}

async function main(args) {
  try {
    if (args.length !== 1 || !args[0] || args[0].startsWith("-"))
      throw new Error("Usage: node parity/review.mjs <review.json>")
    const report = await reviewTransition(args[0])
    console.log(JSON.stringify(report))
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({ ok: false, issues: [error.message] }))
    process.exitCode = 1
  }
}

if (import.meta.main) await main(process.argv.slice(2))
