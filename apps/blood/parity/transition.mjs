import { Buffer } from "node:buffer"
import { hash } from "node:crypto"
import { open } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, resolve } from "node:path"

import { maxFrames, minFrames, pairedSamples } from "./cadence.mjs"
import { readJson } from "./evidence-input.mjs"
import { inspectFramePair } from "./frame-validation.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex")
const channels = 4
const rgbChannels = 3
const pngBitDepthOffset = 24
const chunkOverhead = 12
const maxRegions = 64
const maxPngBytes = 128 * 1024 * 1024
const minPercentOfPeak = 10
const rawLimits = ["mae", "max", "changedPercent"]
const motionLimits = [
  "expected",
  "activeRate",
  "maxRateError",
  "maxRelativeError",
  "maxOnsetMs",
  "minOverlap"
]

export async function verifyTransition(path) {
  return measureTransition(await readJson(path), dirname(resolve(path)))
}

export async function measureTransition(manifest, directory) {
  const pairs = validateManifest(manifest)
  const { reference, candidate, regions, ...settings } = manifest
  const results = regions.map((region) => ({ ...region, frames: [], intervals: [], issues: [] }))

  await measurePairs(directory, manifest, pairs, results)
  for (const region of results) summarizeMotion(region)

  const issues = results.flatMap(({ name, issues: failures }) =>
    failures.map((issue) => `${name} ${issue}`)
  )
  for (const pair of pairs) issues.push(...pair.issues)
  if (pairs.every((pair) => pair.referenceSha256 === pair.candidateSha256))
    issues.push("The entire PNG sequence is byte-identical across sources.")

  return {
    ok: issues.length === 0,
    issues,
    ...settings,
    reference: identity(reference),
    candidate: identity(candidate),
    width: reference.width,
    height: reference.height,
    pairs,
    regions: results
  }
}

function identity({ sourceId, buildId }) {
  return { sourceId, buildId }
}

function validateManifest(manifest) {
  fields(manifest, "manifest", [
    "reviewed",
    "event",
    "scale",
    "maxGapMs",
    "maxSkewMs",
    "reference",
    "candidate",
    "regions"
  ])
  const { reviewed, event, scale, reference, candidate } = manifest
  if (reviewed !== true) throw new Error("Expected a reviewed manifest.")
  checkLabel(event, "event")
  if (![1, 2].includes(scale)) throw new Error("Expected scale 1 or 2.")

  const common = ["sourceId", "buildId", "frames"]
  fields(reference, "reference", [...common, "width", "height", "requiredRegions"])
  fields(candidate, "candidate", common)
  for (const key of ["sourceId", "buildId"]) {
    checkLabel(reference[key], `reference.${key}`)
    checkLabel(candidate[key], `candidate.${key}`)
    if (reference[key].toLowerCase() === candidate[key].toLowerCase())
      throw new Error(`Independent captures require different ${key} values.`)
  }

  dimension(reference.width, scale, 2560, "width")
  dimension(reference.height, scale, 1600, "height")
  const pairs = pairTimes(manifest)
  validateRegions(manifest)
  return pairs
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

function checkLabel(value, name) {
  const valid = typeof value === "string" && value.length > 0 && value.trim() === value
  if (!valid) throw new Error(`Expected nonempty, trimmed ${name}.`)
}

function limit(value, min, max, name) {
  const valid = Number.isFinite(value) && value >= min && value <= max
  if (!valid) throw new Error(`Expected ${name} between ${min} and ${max}, got ${value}.`)
}

function list(value, min, max, name) {
  const valid = Array.isArray(value) && value.length >= min && value.length <= max
  if (!valid) throw new Error(`Expected ${min} to ${max} ${name}.`)
}

function dimension(value, scale, maximum, name) {
  const valid = Number.isSafeInteger(value) && value % scale === 0
  if (!valid) throw new Error(`Invalid physical ${name} at scale ${scale}.`)
  limit(value / scale, 1, maximum, `logical ${name}`)
}

function validateRegions({ reference, regions, scale, maxGapMs }) {
  const { width, height, requiredRegions } = reference
  list(requiredRegions, 1, maxRegions, "requiredRegions")
  list(regions, 1, maxRegions, "regions")
  const geometry = new Map()
  const required = new Set(requiredRegions)
  if (required.size !== requiredRegions.length) throw new Error("Duplicate requiredRegions.")

  for (const region of regions) {
    fields(region, "region", ["name", "x", "y", "width", "height", "raw", "motion"])
    checkLabel(region.name, "region name")
    if (!required.delete(region.name))
      throw new Error(`Unexpected or duplicate region ${region.name}.`)
    validateAxis(region.x, region.width, width / scale, region.name)
    validateAxis(region.y, region.height, height / scale, region.name)
    const key = [region.x, region.y, region.width, region.height].join(",")
    if (geometry.has(key))
      throw new Error(`Duplicate region geometry for ${geometry.get(key)} and ${region.name}.`)
    geometry.set(key, region.name)
    validateLimits(region, maxGapMs)
  }
  if (required.size) throw new Error(`Missing required regions: ${[...required].join(", ")}.`)
  if (!regions.some((region) => region.motion.expected))
    throw new Error("At least one region must expect motion.")
}

function validateAxis(start, size, extent, name) {
  const integer = Number.isSafeInteger(start) && Number.isSafeInteger(size)
  const inside = start >= 0 && size > 0 && start + size <= extent
  if (!integer || !inside) throw new Error(`${name} needs in-bounds integer logical coordinates.`)
}

function validateLimits({ name, raw, motion }, gap) {
  fields(raw, `${name}.raw`, rawLimits)
  limit(raw.mae, 0, 255, "mae")
  limit(raw.max, 0, 255, "max")
  limit(raw.changedPercent, 0, 100, "changedPercent")

  fields(motion, `${name}.motion`, motionLimits)
  if (typeof motion.expected !== "boolean") throw new Error("Expected a boolean motion.expected.")
  limit(motion.activeRate, 0, 255, "activeRate")
  limit(motion.maxRateError, 0, 510, "maxRateError")
  limit(motion.maxRelativeError, 0, 1, "maxRelativeError")
  const ignoresMotion = motion.expected && motion.maxRelativeError === 1
  if (ignoresMotion) throw new Error("maxRelativeError must be below 1 for motion.")
  limit(motion.maxOnsetMs, 0, gap, "maxOnsetMs")
  limit(motion.minOverlap, 0, 1, "minOverlap")
  if (!motion.minOverlap) throw new Error("minOverlap must be positive.")
}

function pairTimes({ reference, candidate, maxGapMs, maxSkewMs }) {
  return pairedSamples({
    referenceMs: sampleTimes(reference.frames, "reference"),
    candidateMs: sampleTimes(candidate.frames, "candidate"),
    maxGapMs,
    maxSkewMs
  })
}

function sampleTimes(frames, side) {
  list(frames, minFrames, maxFrames, `${side} frames`)
  const reviewed = side === "reference"
  const keys = reviewed ? ["path", "atMs", "sha256"] : ["path", "atMs"]
  return frames.map((frame, index) => {
    const name = `${side}[${index}]`
    fields(frame, name, keys)
    checkLabel(frame.path, `${name}.path`)
    if (reviewed && !validDigest(frame.sha256)) throw new Error(`Invalid ${name}.sha256.`)
    return frame.atMs
  })
}

function validDigest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}

async function measurePairs(directory, { reference, candidate, scale }, pairs, regions) {
  const inputs = { directory, seen: new Map(), width: reference.width, height: reference.height }
  let previous
  for (const pair of pairs) {
    const { index } = pair
    const swift = await capture(inputs, reference.frames[index], `reference[${index}]`)
    const blood = await capture(inputs, candidate.frames[index], `candidate[${index}]`)
    pair.referenceSha256 = swift.sha256
    pair.candidateSha256 = blood.sha256
    const check = inspectFramePair(swift, blood, scale)
    pair.alphaMismatches = check.alphaMismatches
    pair.issues = frameIssues(index, check)

    const current = { pair, swift: swift.data, blood: blood.data }
    for (const region of regions) {
      const area = physical(region, scale, reference.width)
      measureFrame(region, area, current)
      if (previous) measureInterval(region, area, previous, current)
    }
    previous = current
  }
}

function frameIssues(index, check) {
  const issues = []
  if (check.alphaMismatches)
    issues.push(`frame ${index} whole-frame alpha mismatches: ${check.alphaMismatches}`)
  for (const side of ["reference", "candidate"]) {
    const label = `${side}[${index}]`
    if (!check[side].opaqueInside) issues.push(`${label} must be opaque inside the window.`)
    if (check[side].blank) issues.push(`${label} capture is blank.`)
  }
  return issues
}

async function capture(inputs, frame, name) {
  const bytes = await readUnique(inputs, frame.path, name)
  const sha256 = hash("sha256", bytes)
  if (frame.sha256 && frame.sha256 !== sha256)
    throw new Error(`${name} SHA256 differs from review. Expected ${frame.sha256}, got ${sha256}.`)

  if (!stillPng(bytes)) throw new Error(`${name} must be a still 8-bit PNG.`)
  const limitInputPixels = inputs.width * inputs.height
  const image = sharp(bytes, { limitInputPixels, failOn: "warning" })
  const { width, height } = await image.metadata()
  if (width !== inputs.width || height !== inputs.height)
    throw new Error(`${name} is ${width}x${height}, expected ${inputs.width}x${inputs.height}.`)

  const data = await image.toColourspace("srgb").ensureAlpha().raw().toBuffer()
  if (data.length !== limitInputPixels * channels) throw new Error(`Invalid ${name} RGBA data.`)
  return { width, height, data, sha256 }
}

async function readUnique({ directory, seen }, path, name) {
  const file = await open(resolve(directory, path), "r")
  try {
    const stat = await file.stat({ bigint: true })
    const id = `${stat.dev}:${stat.ino}`
    if (seen.has(id)) throw new Error(`${name} reuses the file for ${seen.get(id)}.`)
    if (!stat.isFile() || stat.size > maxPngBytes) throw new Error(`Invalid file for ${name}.`)
    seen.set(id, name)
    return await file.readFile()
  } finally {
    await file.close()
  }
}

function stillPng(bytes) {
  if (!bytes.subarray(0, pngSignature.length).equals(pngSignature)) return false
  if (bytes[pngBitDepthOffset] !== 8) return false
  let offset = pngSignature.length
  while (offset + chunkOverhead <= bytes.length) {
    const chunk = bytes.toString("latin1", offset + 4, offset + 8)
    if (chunk === "acTL") return false
    offset += bytes.readUInt32BE(offset) + chunkOverhead
    if (chunk === "IEND") return offset === bytes.length
  }
  return false
}

function physical({ x, y, width, height }, scale, stride) {
  const start = (y * stride + x) * scale * channels
  const rows = height * scale
  const rowBytes = width * scale * channels
  return { start, rows, rowBytes, stride: stride * channels, pixels: width * height * scale ** 2 }
}

function* rowOffsets({ rows, start, stride }) {
  for (let row = 0; row < rows; row++) yield start + row * stride
}

function measureFrame(region, area, { pair, swift, blood }) {
  const raw = rawErrors(area, swift, blood)
  const { index } = pair
  region.frames.push({ index, ...raw })
  if (raw.alphaMismatches)
    region.issues.push(`frame ${index} has ${raw.alphaMismatches} alpha mismatches`)
  for (const key of rawLimits) {
    if (raw[key] > region.raw[key])
      region.issues.push(`frame ${index} ${key} ${raw[key]} > ${region.raw[key]}`)
  }
}

function rawErrors(area, swift, blood) {
  const { pixels } = area
  let sum = 0
  let max = 0
  let changed = 0
  let alphaMismatches = 0
  for (const start of rowOffsets(area)) {
    for (let i = start; i < start + area.rowBytes; i += channels) {
      const alpha = Math.abs(swift[i + rgbChannels] - blood[i + rgbChannels])
      if (alpha) alphaMismatches++
      let peak = alpha
      for (let c = i; c < i + rgbChannels; c++) {
        const delta = Math.max(alpha, Math.abs(swift[c] - blood[c]))
        peak = Math.max(peak, delta)
        sum += delta
      }
      if (peak) changed++
      max = Math.max(max, peak)
    }
  }

  const mae = sum / (rgbChannels * pixels)
  const changedPercent = (100 * changed) / pixels
  return { pixels, mae, max, changed, changedPercent, alphaMismatches }
}

function measureInterval(region, area, before, after) {
  const start = before.pair
  const end = after.pair
  const referenceMs = end.referenceMs - start.referenceMs
  const candidateMs = end.candidateMs - start.candidateMs
  const { activeRate, maxRateError } = region.motion
  const rates = measureRates(area, before, after, referenceMs, candidateMs)
  const reference = activity(
    start.referenceMs,
    end.referenceMs,
    rates.swift,
    activeRate,
    region.motion.expected
  )
  const candidate = activity(
    start.candidateMs,
    end.candidateMs,
    rates.blood,
    activeRate,
    region.motion.expected
  )
  const { index } = end
  region.intervals.push({ index, reference, candidate, rateError: rates.error })
  if (rates.error > maxRateError)
    region.issues.push(`interval to frame ${index} rate error ${rates.error} > ${maxRateError}`)
}

function activity(startMs, endMs, rate, threshold, moving) {
  const active = (!moving || endMs > 0) && rate > threshold
  return { startMs, endMs, rate, active }
}

function measureRates(area, before, after, referenceMs, candidateMs) {
  let swift = 0
  let blood = 0
  let error = 0
  for (const start of rowOffsets(area)) {
    for (let i = start; i < start + area.rowBytes; i += channels) {
      for (let c = i; c < i + channels; c++) {
        const a = visible(after.swift, i, c) - visible(before.swift, i, c)
        const b = visible(after.blood, i, c) - visible(before.blood, i, c)
        swift += Math.abs(a)
        blood += Math.abs(b)
        error += Math.abs(a * candidateMs - b * referenceMs)
      }
    }
  }
  const samples = area.pixels * channels
  return {
    swift: swift / (samples * referenceMs),
    blood: blood / (samples * candidateMs),
    error: error / (samples * referenceMs * candidateMs)
  }
}

function visible(data, pixel, channel) {
  const alphaIndex = pixel + rgbChannels
  const alpha = data[alphaIndex]
  const unchanged = alpha === 255 || channel === alphaIndex
  if (unchanged) return data[channel]
  return (data[channel] * alpha) / 255
}

function summarizeMotion(region) {
  const { intervals, issues, motion } = region
  const reference = activeIntervals(region, "reference")
  const candidate = activeIntervals(region, "candidate")
  const referenceOnsetMs = reference[0]?.endMs ?? null
  const candidateOnsetMs = candidate[0]?.endMs ?? null
  const bothActive = reference.length > 0 && candidate.length > 0
  const onsetErrorMs = bothActive ? Math.abs(referenceOnsetMs - candidateOnsetMs) : null
  const activeOverlap = overlap(reference, candidate)
  const relativeError = relativeRateError(intervals)
  region.summary = {
    referenceOnsetMs,
    candidateOnsetMs,
    onsetErrorMs,
    activeOverlap,
    relativeError
  }

  if (onsetErrorMs !== null && onsetErrorMs > motion.maxOnsetMs)
    issues.push(`onset error ${onsetErrorMs} ms > ${motion.maxOnsetMs} ms`)
  if (activeOverlap !== null && activeOverlap < motion.minOverlap)
    issues.push(`active overlap ${activeOverlap} < ${motion.minOverlap}`)
  if (relativeError !== null && relativeError > motion.maxRelativeError)
    issues.push(`relative motion error ${relativeError} > ${motion.maxRelativeError}`)
}

function activeIntervals({ intervals, issues, motion }, side) {
  const samples = intervals.map((interval) => interval[side])
  const active = samples.filter((sample) => sample.active)
  const issue = activityIssue(motion.expected, samples, active)
  if (issue) issues.push(`${side} ${issue}`)
  return active
}

function activityIssue(expected, samples, active) {
  if (!expected) return active.length ? "moved in a stationary region" : null

  const peak = Math.max(...samples.map(movement))
  if (peak === 0) return "is frozen"
  if (active.length < 2) return "needs two active intervals"

  const minimum = (peak * minPercentOfPeak) / 100
  const meaningful = active.filter((sample) => movement(sample) >= minimum)
  if (meaningful.length < 2)
    return `needs two active intervals with at least ${minPercentOfPeak}% of peak movement each`
  return null
}

function movement(sample) {
  return sample.rate * postEventMs(sample)
}

function postEventMs({ startMs, endMs }) {
  return Math.max(0, endMs - Math.max(0, startMs))
}

function relativeRateError(intervals) {
  let error = 0
  let total = 0
  for (const { reference, candidate, rateError } of intervals) {
    const reviewedMs = postEventMs(reference)
    error += rateError * reviewedMs
    total += (reference.rate + candidate.rate) * reviewedMs
  }
  if (total === 0) return null
  return error / total
}

function duration(intervals) {
  return intervals.reduce((sum, sample) => sum + postEventMs(sample), 0)
}

function overlap(reference, candidate) {
  let intersection = 0
  let i = 0
  let j = 0
  while (i < reference.length && j < candidate.length) {
    const start = Math.max(0, reference[i].startMs, candidate[j].startMs)
    const end = Math.min(reference[i].endMs, candidate[j].endMs)
    intersection += Math.max(0, end - start)
    if (reference[i].endMs <= candidate[j].endMs) i++
    else j++
  }
  const union = duration(reference) + duration(candidate) - intersection
  if (!union) return null
  return intersection / union
}

async function main(args) {
  try {
    if (args.length !== 1 || args[0].startsWith("-"))
      throw new Error("Usage: node parity/transition.mjs <manifest.json>")
    const report = await verifyTransition(args[0])
    console.log(JSON.stringify(report))
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({ ok: false, issues: [error.message] }))
    process.exitCode = 1
  }
}

if (import.meta.main) await main(process.argv.slice(2))
