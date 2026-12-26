import { createRequire } from "node:module"
import { parseArgs } from "node:util"

export function difference(reference, candidate, region) {
  const { width, height } = reference
  if (width !== candidate.width || height !== candidate.height)
    throw new Error("Capture both windows at the same size and display scale.")
  const [left, top, w, h] = region ?? [0, 0, width, height]
  if (
    ![left, top, w, h].every(Number.isSafeInteger) ||
    left < 0 ||
    top < 0 ||
    w <= 0 ||
    h <= 0 ||
    left + w > width ||
    top + h > height
  )
    throw new Error("Expected an in-bounds region in physical pixels.")

  return measure(reference, candidate, [left, top, w, h], 0, 0)
}

function measure(reference, candidate, [left, top, w, h], dx, dy) {
  const { width } = reference
  const shift = (dy * width + dx) * 4
  let different = 0
  let sum = 0
  let max = 0
  for (let y = top; y < top + h; y++) {
    let offset = (width * y + left) * 4
    for (let x = left; x < left + w; x++) {
      let largest = 0
      for (let channel = 0; channel < 4; channel++) {
        const delta = Math.abs(reference.data[offset] - candidate.data[offset + shift])
        sum += delta
        largest = Math.max(largest, delta)
        offset++
      }
      if (largest > 0) different++
      max = Math.max(max, largest)
    }
  }
  return { pixels: w * h, different, mean: sum / (w * h * 4), max }
}

export function displacement(reference, candidate, region) {
  if (!region) throw new Error("Choose a control with --region to measure its displacement.")
  const baseline = difference(reference, candidate, region)
  return bestOffset(reference, candidate, region, baseline.mean)
}

function bestOffset(reference, candidate, region, baseline) {
  let best = { dx: 0, dy: 0, mean: baseline }
  if (baseline === 0) return best
  const [left, top, w, h] = region
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      if (
        (dx === 0 && dy === 0) ||
        left + dx < 0 ||
        top + dy < 0 ||
        left + dx + w > candidate.width ||
        top + dy + h > candidate.height
      )
        continue
      const { mean } = measure(reference, candidate, region, dx, dy)
      if (
        mean < best.mean ||
        (mean === best.mean && dx * dx + dy * dy < best.dx * best.dx + best.dy * best.dy)
      )
        best = { dx, dy, mean }
    }
  }
  return best
}

async function capture(path) {
  const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
  const input = sharp(path, { limitInputPixels: 40_000_000 })
  const { data, info } = await input
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

export function regions(values) {
  if (!values?.length) return [undefined]
  return values.map((value) => {
    if (value === "full") return undefined
    if (!/^\d+,\d+,\d+,\d+$/.test(value))
      throw new Error("Use --region x,y,width,height or --region full")
    return value.split(",").map(Number)
  })
}

export function physicalRegions(areas, windowSize, reference) {
  if (!windowSize) return areas
  if (!/^[1-9]\d*x[1-9]\d*$/.test(windowSize)) throw new Error("Use --window widthxheight")
  const [width, height] = windowSize.split("x").map(Number)
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    reference.width * height !== reference.height * width
  )
    throw new Error("The reference capture must match the window's aspect ratio.")
  const scale = reference.width / width
  return areas.map((area) => {
    if (!area) return undefined
    const [left, top, w, h] = area
    if (left + w > width || top + h > height) throw new Error("Region exceeds the logical window.")
    const x = Math.round(left * scale)
    const y = Math.round(top * scale)
    return [x, y, Math.round((left + w) * scale) - x, Math.round((top + h) * scale) - y]
  })
}

async function compare() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      window: { type: "string" },
      region: { type: "string", multiple: true },
      exact: { type: "boolean" },
      displacement: { type: "boolean" }
    }
  })
  const [source, ...files] = positionals
  if (!files.length)
    throw new Error("Pass a Swift PNG followed by at least one same-size client PNG.")
  const areas = regions(values.region)
  if (values.displacement && !areas.some(Boolean))
    throw new Error("Choose a control with --region to measure its displacement.")
  const reference = await capture(source)
  const resolved = physicalRegions(areas, values.window, reference)
  for (const file of files) {
    const candidate = await capture(file)
    for (const region of resolved) {
      const metrics = difference(reference, candidate, region)
      const offset =
        values.displacement && region
          ? bestOffset(reference, candidate, region, metrics.mean)
          : undefined
      console.log(JSON.stringify({ source, file, region, ...metrics, offset }))
      if (values.exact && metrics.different) process.exitCode = 1
    }
  }
}

if (import.meta.main) await compare()
