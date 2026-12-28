import { Buffer } from "node:buffer"
import { hash } from "node:crypto"
import { open, readFile, realpath, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"

import { measureLayers } from "./icon-metrics.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const maxWidth = 2560
const maxHeight = 1600
const maxCornerRadiusPt = 32
const maxSlotSide = 24
const maxSlotPercent = 1
const guard = 1
const rectangleKeys = ["name", "x", "y", "width", "height"]
const metrics = ["mae", "changed", "changedPercent", "max", "p99"]
const usage =
  "node apps/blood/parity/compare.mjs <swift.png> <blood.png> <fixture.json> [--diff <new.png>]"

const alphaError = "Alpha must match exactly, including non-opaque corners."

export async function comparePngs(swift, blood, fixture) {
  const result = await diagnose(swift, blood, fixture)
  if (result.report.alphaMismatches) throw new Error(alphaError)
  return result
}

async function diagnose(swift, blood, fixture) {
  validateFixture(fixture)
  if (!Buffer.isBuffer(swift) || !Buffer.isBuffer(blood))
    throw new Error("Expected Swift and Blood PNG buffers.")
  if (hash("sha256", swift) !== fixture.reference.sha256)
    throw new Error("Swift PNG SHA256 differs from the reviewed reference.")

  const [reference, candidate] = await Promise.all([
    decode(swift, fixture.reference, "Swift"),
    decode(blood, fixture.reference, "Blood")
  ])
  const issues = []
  const { diff, alphaMismatches } = differences(reference, candidate, fixture.scale, issues)
  if (alphaMismatches) issues.push(alphaError)
  const excluded = new Uint8Array(reference.width * reference.height)
  const icons = inspectIcons(reference, candidate, fixture, diff, excluded, issues)
  const frame = measureArea(diff, excluded, fixture.reference, fixture.budgets, "frame", issues)
  const regions = fixture.regions.map((region) => ({
    name: region.name,
    ...measureArea(
      diff,
      excluded,
      physical(region, fixture.scale),
      region.budgets,
      region.name,
      issues
    )
  }))

  const report = {
    ok: issues.length === 0,
    issues,
    reference: fixture.reference,
    candidateSha256: hash("sha256", blood),
    scale: fixture.scale,
    alphaMismatches,
    ...frame,
    regions,
    icons
  }
  return { report, diff }
}

export function validateFixture(fixture) {
  fields(fixture, ["reviewed", "reference", "scale", "slots", "regions", "budgets"], "fixture")
  const { reviewed, reference, scale, slots, regions, budgets } = fixture
  if (reviewed !== true) throw new Error("The fixture must be reviewed.")
  if (![1, 2].includes(scale)) throw new Error("Expected scale 1 or 2.")
  validateReference(reference, scale)
  validateBudgets(budgets, reference.width * reference.height, "frame")

  if (!Array.isArray(slots) || slots.length > 128) throw new Error("Expected up to 128 slots.")
  if (!Array.isArray(regions) || !regions.length || regions.length > 64)
    throw new Error("Expected 1 to 64 regions.")
  const names = new Set()
  for (const slot of slots) {
    const reviewedArt = slot != null && Object.hasOwn(slot, "artworkSha256")
    fields(slot, reviewedArt ? [...rectangleKeys, "artworkSha256"] : rectangleKeys, "slot")
    if (reviewedArt && !digest(slot.artworkSha256)) {
      throw new Error("Expected slot.artworkSha256 as lowercase hex.")
    }
    validateRectangle(slot, reference, scale, names)
  }
  validateSlots(slots, reference, scale)

  for (const region of regions) {
    fields(region, [...rectangleKeys, "budgets"], "region")
    validateRectangle(region, reference, scale, names)
    validateBudgets(region.budgets, region.width * region.height * scale ** 2, region.name)
    if (slots.some((slot) => contains(physical(slot, 1, guard), region)))
      throw new Error(`${region.name} would have no non-icon pixels.`)
  }
}

function fields(value, keys, label) {
  const record = value !== null && typeof value === "object" && !Array.isArray(value)
  if (!record) throw new Error(`Expected a ${label} object.`)
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`Missing ${label}.${key}.`)
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`Unknown ${label}.${key}.`)
  }
}

function digest(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
}

function validateReference(reference, scale) {
  fields(reference, ["sha256", "width", "height"], "reference")
  const { sha256, width, height } = reference
  if (!digest(sha256)) throw new Error("Expected the Swift PNG SHA256 as lowercase hex.")
  const validWidth = integer(width / scale, 1, maxWidth)
  const validHeight = integer(height / scale, 1, maxHeight)
  if (!Number.isInteger(width) || !Number.isInteger(height) || !validWidth || !validHeight)
    throw new Error("Invalid physical reference dimensions for this scale.")
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function validateBudgets(budgets, pixels, label) {
  fields(budgets, ["raw", "nonIcon"], `${label}.budgets`)
  for (const scope of ["raw", "nonIcon"]) {
    const budget = budgets[scope]
    fields(budget, metrics, `${label}.${scope}`)
    for (const key of metrics) {
      if (!validLimit(key, budget[key], pixels))
        throw new Error(`Invalid budget for ${label}.${scope}.${key}.`)
    }
  }
}

function validLimit(key, value, pixels) {
  if (key === "changed") return integer(value, 0, pixels)
  if (key === "max" || key === "p99") return integer(value, 0, 255)
  const ceiling = key === "changedPercent" ? 100 : 255
  return Number.isFinite(value) && value >= 0 && value <= ceiling
}

function validateRectangle(rect, reference, scale, names) {
  const { name, x, y, width, height } = rect
  const validName = typeof name === "string" && name.length > 0 && name.trim() === name
  if (!validName) throw new Error("Expected a nonempty, trimmed name.")
  if (names.has(name)) throw new Error(`Duplicate name ${name}.`)
  names.add(name)

  const right = reference.width / scale
  const bottom = reference.height / scale
  const horizontal = integer(x, 0, right) && integer(width, 1, right - x)
  const vertical = integer(y, 0, bottom) && integer(height, 1, bottom - y)
  if (!horizontal || !vertical)
    throw new Error(`${name} needs in-bounds integer logical coordinates.`)
}

function validateSlots(slots, reference, scale) {
  let area = 0
  for (const slot of slots) {
    const sides = [slot.width, slot.height]
    if (!sides.every((side) => side > 2 * guard && side <= maxSlotSide))
      throw new Error(`${slot.name} needs a slot side between 3 and ${maxSlotSide}.`)
    const other = slots.find((rect) => rect !== slot && overlaps(slot, rect))
    if (other) throw new Error(`Slots ${slot.name} and ${other.name} overlap.`)
    area += slot.width * slot.height * scale ** 2
  }
  if (area * 100 > reference.width * reference.height * maxSlotPercent)
    throw new Error(`Total slot area exceeds ${maxSlotPercent}% of the frame.`)
}

function overlaps(a, b) {
  const horizontal = a.x < b.x + b.width && b.x < a.x + a.width
  const vertical = a.y < b.y + b.height && b.y < a.y + a.height
  return horizontal && vertical
}

function contains(outer, inner) {
  const startsInside = inner.x >= outer.x && inner.y >= outer.y
  const rightInside = inner.x + inner.width <= outer.x + outer.width
  const bottomInside = inner.y + inner.height <= outer.y + outer.height
  return startsInside && rightInside && bottomInside
}

async function decode(bytes, expected, label) {
  const limitInputPixels = expected.width * expected.height
  const image = sharp(bytes, { limitInputPixels, failOn: "warning" })
  const meta = await image.metadata()
  const still = meta.format === "png" && (meta.pages ?? 1) === 1
  if (!still || meta.depth !== "uchar") throw new Error(`${label} must be a still 8-bit PNG.`)
  if (meta.width !== expected.width || meta.height !== expected.height)
    throw new Error(`${label} dimensions differ from the reviewed reference.`)

  const { data, info } = await image
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const { width, height, channels } = info
  if (channels !== 4 || data.length !== limitInputPixels * 4)
    throw new Error(`Invalid ${label} RGBA data.`)
  return { width, height, channels, data }
}

function differences(reference, candidate, scale, issues) {
  const { width, height, data: source } = reference
  const target = candidate.data
  const data = Buffer.allocUnsafe(width * height * 3)
  const radius = Math.min(maxCornerRadiusPt * scale, Math.floor((Math.min(width, height) - 1) / 2))
  let alphaMismatches = 0
  let firstOpaque
  let uniform = true
  let out = 0
  for (let i = 0; i < source.length; i += 4) {
    const alpha = Math.abs(source[i + 3] - target[i + 3])
    if (alpha) alphaMismatches++
    const opaque = source[i + 3] === 255 && target[i + 3] === 255
    if (opaque) firstOpaque ??= i
    if (
      (source[i + 3] !== 255 && !outsideCorner(reference, i, radius)) ||
      (target[i + 3] !== 255 && !outsideCorner(candidate, i, radius))
    )
      throw new Error("Both captures must be opaque inside the window.")

    for (let c = 0; c < 3; c++) {
      data[out++] = Math.max(alpha, Math.abs(source[i + c] - target[i + c]))
      if (opaque && target[i + c] !== target[firstOpaque + c]) uniform = false
    }
  }
  if (uniform) issues.push("Blood capture is blank.")
  return { diff: { width, height, channels: 3, data }, alphaMismatches }
}

function outsideCorner({ width, height, data }, offset, radius) {
  const x = (offset / 4) % width
  const y = Math.floor(offset / 4 / width)
  const dx = Math.min(x, width - 1 - x)
  const dy = Math.min(y, height - 1 - y)
  if (dx + dy >= radius) return false

  const horizontal = x < width / 2 ? -4 : 4
  const vertical = y < height / 2 ? -4 * width : 4 * width
  const reachesSide = dx === 0 || data[offset + horizontal + 3] !== 255
  const reachesTopOrBottom = dy === 0 || data[offset + vertical + 3] !== 255
  return reachesSide && reachesTopOrBottom
}

function physical({ x, y, width, height }, scale, inset = 0) {
  return {
    x: (x + inset) * scale,
    y: (y + inset) * scale,
    width: (width - 2 * inset) * scale,
    height: (height - 2 * inset) * scale
  }
}

function inspectIcons(reference, candidate, fixture, diff, excluded, issues) {
  return fixture.slots.map((slot) => {
    const { result, source, target } = measureLayers(reference, candidate, slot, fixture.scale)
    const artworkSha256 = hash("sha256", target)
    const reviewed = slot.artworkSha256 === artworkSha256
    if (slot.artworkSha256 && !reviewed)
      result.issues.push(`${slot.name} artwork differs from the reviewed Blood silhouette`)
    const measured = result.reference != null && result.candidate != null
    const ok = result.ok && measured && result.issues.length === 0
    const raw = summarize(diff, physical(slot, fixture.scale))
    let excludedBounds = null
    let excludedPixels = 0
    if (ok) {
      excludedBounds = glyphBounds(result.reference, slot, fixture.scale)
      excludedPixels = excludeInk(
        excluded,
        diff.width,
        excludedBounds,
        physical(slot, fixture.scale),
        source,
        target,
        reviewed
      )
    } else {
      issues.push(`Icon ${slot.name} failed measurement.`)
    }
    return { name: slot.name, ...result, ok, artworkSha256, raw, excludedBounds, excludedPixels }
  })
}

function glyphBounds({ center, width, height }, slot, scale) {
  const x = center.x - width / 2
  const y = center.y - height / 2
  const bounds = physical({ x, y, width, height }, scale)
  const interior = physical(slot, scale, guard)
  const valid = Object.values(bounds).every(Number.isSafeInteger) && width > 0 && height > 0
  if (!valid || !contains(interior, bounds))
    throw new Error(`Invalid Swift glyph bounds for ${slot.name}.`)
  return bounds
}

function excludeInk(excluded, stride, bounds, slot, source, target, reviewed) {
  let count = 0
  for (let y = bounds.y; y < bounds.y + bounds.height; y++) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x++) {
      const i = (y - slot.y) * slot.width + x - slot.x
      const ink = reviewed ? source[i] || target[i] : source[i] && target[i]
      if (!ink) continue
      excluded[y * stride + x] = 1
      count++
    }
  }
  return count
}

function measureArea(diff, excluded, area, budgets, label, issues) {
  const raw = summarize(diff, area)
  const nonIcon = summarize(diff, area, excluded)
  checkBudget(raw, budgets.raw, `${label}.raw`, issues)
  checkBudget(nonIcon, budgets.nonIcon, `${label}.nonIcon`, issues)
  return { raw, nonIcon, excludedPixels: raw.pixels - nonIcon.pixels }
}

function checkBudget(result, limits, label, issues) {
  const exceeded = metrics.filter((key) => result[key] > limits[key])
  if (!exceeded.length) return
  const details = exceeded.map((key) => `${key} ${result[key]} > ${limits[key]}`)
  issues.push(`${label} ${details.join(", ")}`)
}

function summarize(diff, { x = 0, y = 0, width, height }, excluded) {
  const histogram = new Uint32Array(256)
  let pixels = 0
  let sum = 0
  let max = 0
  for (let row = y; row < y + height; row++) {
    const start = row * diff.width + x
    for (let p = start; p < start + width; p++) {
      if (excluded?.[p]) continue
      const r = diff.data[p * 3]
      const g = diff.data[p * 3 + 1]
      const b = diff.data[p * 3 + 2]
      const peak = Math.max(r, g, b)
      histogram[peak]++
      sum += r + g + b
      max = Math.max(max, peak)
      pixels++
    }
  }
  if (!pixels) throw new Error("No pixels left to compare.")
  const changed = pixels - histogram[0]
  const changedPercent = (100 * changed) / pixels
  const p99 = percentile99(histogram, pixels)
  return { pixels, mae: sum / (3 * pixels), changed, changedPercent, max, p99 }
}

function percentile99(histogram, pixels) {
  let rank = pixels - Math.floor(pixels / 100)
  for (let delta = 0; delta < histogram.length; delta++) {
    rank -= histogram[delta]
    if (rank <= 0) return delta
  }
  throw new Error("Incomplete pixel histogram.")
}

async function main(args) {
  const [swift, blood, fixture, flag, output] = args
  const withDiff = args.length === 5 && flag === "--diff" && /\.png$/i.test(output)
  if (args.length !== 3 && !withDiff) throw new Error(usage)
  if (args.slice(0, 3).some((path) => !path || path.startsWith("-"))) throw new Error(usage)

  const reviewed = JSON.parse(await readFile(fixture, "utf8"))
  const reference = await readCapture(swift)
  const candidate = await readCapture(blood, reference)
  const { report, diff } = await diagnose(reference.bytes, candidate.bytes, reviewed)
  if (output) {
    const { data, ...raw } = diff
    const png = await sharp(data, { raw }).png().toBuffer()
    await writeFile(output, png, { flag: "wx" })
  }

  console.log(JSON.stringify(report))
  if (!report.ok) process.exitCode = 1
}

async function readCapture(path, reference) {
  const file = await open(path, "r")
  try {
    const { dev, ino } = await file.stat({ bigint: true })
    const sameFile = dev === reference?.dev && ino === reference?.ino
    if (sameFile) throw new Error("Swift and Blood captures must be different files.")
    return { dev, ino, bytes: await file.readFile() }
  } finally {
    await file.close()
  }
}

async function isMain() {
  if (import.meta.main !== undefined) return import.meta.main
  if (!process.argv[1]) return false
  const entry = await realpath(process.argv[1]).catch(() => null)
  return entry === import.meta.filename
}

if (await isMain()) {
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
