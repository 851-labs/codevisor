import { Buffer } from "node:buffer"

export const iconLimits = Object.freeze({
  clearMarginPt: 1,
  backgroundTolerance: 8,
  minimumBackgroundFraction: 0.8,
  minimumContrast: 16,
  minimumComponentPixels: 2,
  minimumComponentPt2: 0.5,
  minimumInkPt2: 1,
  contrastPercentile: 0.9,
  outlineFraction: 0.25,
  sizeDeltaPt: 0,
  centerDeltaPt: 0.5,
  centroidDeltaPt: 1.5,
  relativeWeightDelta: 0.2,
  contrastDelta: 12,
  relativeContrastDelta: 0.15,
  tintDelta: 12
})

export function measureIcon(reference, candidate, slot, scale) {
  return measureLayers(reference, candidate, slot, scale).result
}

export function measureLayers(reference, candidate, slot, scale) {
  const rect = pixelRect(slot, scale)
  const expected = measurePatch(reference, rect, "reference")
  const actual = measurePatch(candidate, rect, "candidate")
  const issues = [...patchIssues(expected, "reference"), ...patchIssues(actual, "candidate")]

  const bothPresent = !expected.metrics.missing && !actual.metrics.missing
  if (bothPresent) issues.push(...compareInk(expected, actual))

  const result = {
    ok: issues.length === 0,
    issues: issues.map((issue) => `${slot.name} ${issue}`),
    reference: expected.metrics,
    candidate: actual.metrics
  }
  return { result, source: artwork(rect, expected.ink), target: artwork(rect, actual.ink) }
}

const strokeBytes = 4

export function hasInk(layer, pixel) {
  return layer[pixel * strokeBytes] !== 0
}

function artwork({ width, height }, ink) {
  const layer = Buffer.alloc(width * height * strokeBytes)
  for (const { x, y, strength, rgb } of ink) {
    const offset = (y * width + x) * strokeBytes
    layer[offset] = strength
    layer.set(rgb, offset + 1)
  }
  return layer
}

function patchIssues({ metrics }, side) {
  const issues = []
  if (!metrics.cleanBackground) issues.push(`${side} has an unreliable background ring`)
  if (metrics.missing) issues.push(`${side} is missing credible ink`)
  if (metrics.spill) issues.push(`${side} ink spills into the clear margin`)
  if (metrics.cropEdges.length)
    issues.push(`${side} touches crop edge ${metrics.cropEdges.join(", ")}`)
  return issues
}

function compareInk(expected, actual) {
  const reference = expected.metrics
  const candidate = actual.metrics
  const issues = []
  const check = (metric, delta, limit) => {
    if (delta > limit)
      issues.push(`${metric} differs by ${delta.toFixed(3)} (limit ${limit.toFixed(3)})`)
  }

  check("width (pt)", Math.abs(reference.width - candidate.width), iconLimits.sizeDeltaPt)
  check("height (pt)", Math.abs(reference.height - candidate.height), iconLimits.sizeDeltaPt)
  check("center (pt)", distance(reference.center, candidate.center), iconLimits.centerDeltaPt)
  check(
    "centroid (pt)",
    distance(reference.centroid, candidate.centroid),
    iconLimits.centroidDeltaPt
  )

  const weightChange = Math.abs(candidate.visualWeight / reference.visualWeight - 1)
  const areaChange = Math.abs(candidate.inkArea / reference.inkArea - 1)
  check("relative visual weight", weightChange, iconLimits.relativeWeightDelta)
  check("relative ink area", areaChange, iconLimits.relativeWeightDelta)

  const contrastLimit = Math.min(
    iconLimits.contrastDelta,
    reference.contrast * iconLimits.relativeContrastDelta
  )
  check("contrast", Math.abs(candidate.contrast - reference.contrast), contrastLimit)
  check("tint", channelDistance(reference.tint, candidate.tint), iconLimits.tintDelta)
  compareAppearance(expected, actual, check)
  return issues
}

function compareAppearance(expected, actual, check) {
  const reference = inkAppearance(expected)
  const candidate = inkAppearance(actual)
  const luminanceDelta = Math.abs(candidate.luminanceContrast - reference.luminanceContrast)
  const luminanceLimit = Math.max(
    reference.luminanceContrast * iconLimits.relativeWeightDelta,
    expected.metrics.inkArea / channelMax
  )
  check("integrated luminance contrast (pt²)", luminanceDelta, luminanceLimit)

  const distances = reference.colors.map((channel, i) =>
    distributionDistance(channel, candidate.colors[i])
  )
  check("tint distribution", Math.max(...distances), iconLimits.tintDelta)
}

const channelMax = 255
const colorAxisCount = 6
const linearChannels = Array.from({ length: channelMax + 1 }, (_, value) => {
  const encoded = value / channelMax
  if (encoded <= 0.04045) return encoded / 12.92
  return ((encoded + 0.055) / 1.055) ** 2.4
})

function luminance([red, green, blue]) {
  return (
    0.2126 * linearChannels[red] + 0.7152 * linearChannels[green] + 0.0722 * linearChannels[blue]
  )
}

function inkAppearance({ metrics, ink, scale }) {
  const background = luminance(metrics.background)
  const counts = Array.from({ length: colorAxisCount }, () => new Float64Array(channelMax + 1))
  let luminanceContrast = 0
  let total = 0
  for (const { rgb, strength } of ink) {
    luminanceContrast += Math.abs(luminance(rgb) - background)
    const weight = Math.min(strength, metrics.contrast)
    const channels = foregroundChannels(rgb, metrics.background, weight / metrics.contrast)
    for (const [i, value] of channels.entries()) counts[i][Math.round(value)] += weight
    total += weight
  }

  const colors = counts.map((channel) => channel.map((weight) => weight / total))
  return { luminanceContrast: luminanceContrast / scale ** 2, colors }
}

function foregroundChannels(rgb, background, coverage) {
  const [red, green, blue] = rgb.map((value, i) => {
    const foreground = background[i] + (value - background[i]) / coverage
    return Math.max(0, Math.min(channelMax, foreground))
  })
  return [
    red,
    green,
    blue,
    (red - green + channelMax) / 2,
    (green - blue + channelMax) / 2,
    (blue - red + channelMax) / 2
  ]
}

function distributionDistance(reference, candidate) {
  let cumulativeDifference = 0
  let total = 0
  for (let value = 0; value < channelMax; value++) {
    cumulativeDifference += reference[value] - candidate[value]
    total += Math.abs(cumulativeDifference)
  }
  return total
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function pixelRect(slot, scale) {
  if (!Number.isSafeInteger(scale) || scale < 1)
    throw new RangeError("Expected a positive integer scale")
  const { name, x, y, width, height } = slot
  if (typeof name !== "string" || !name.trim()) throw new TypeError("Expected a named icon slot")
  const validOrigin = x >= 0 && y >= 0
  const integers = [x, y, width, height].every(Number.isSafeInteger)
  const hasInterior = Math.min(width, height) > 2 * iconLimits.clearMarginPt
  if (!integers || !validOrigin || !hasInterior) throw new RangeError(`Invalid icon slot ${name}`)

  return { x: x * scale, y: y * scale, width: width * scale, height: height * scale, scale }
}

function measurePatch(image, rect, side) {
  const pixels = readPatch(image, rect, side)
  const ring = pixels.filter((pixel) => inMargin(pixel, rect))
  const background = medianColor(ring)
  for (const pixel of pixels) pixel.strength = channelDistance(pixel.rgb, background)

  const clean = ring.filter((pixel) => pixel.strength <= iconLimits.backgroundTolerance)
  const cleanBackground = clean.length / ring.length >= iconLimits.minimumBackgroundFraction
  const ink = collectInk(pixels, rect)
  const metrics = { background, cleanBackground, ...inkMetrics(ink, rect) }
  return { metrics, ink, scale: rect.scale }
}

function readPatch(image, rect, side) {
  const { width, height, channels, data } = image
  const dimensions = [width, height].every((n) => Number.isSafeInteger(n) && n > 0)
  const rgba = channels === 4 && Buffer.isBuffer(data) && data.length === width * height * channels
  if (!dimensions || !rgba) throw new TypeError(`Expected a packed RGBA buffer for ${side}`)
  if (rect.x + rect.width > width || rect.y + rect.height > height)
    throw new RangeError(`Icon slot outside ${side} image`)

  const pixels = []
  for (let y = 0; y < rect.height; y++) {
    for (let x = 0; x < rect.width; x++) {
      const offset = ((rect.y + y) * width + rect.x + x) * channels
      if (data[offset + 3] !== channelMax)
        throw new TypeError(`Expected opaque pixels in ${side} slot`)
      const rgb = [data[offset], data[offset + 1], data[offset + 2]]
      pixels.push({ x, y, rgb })
    }
  }
  return pixels
}

function inMargin({ x, y }, rect) {
  const inset = Math.min(x, y, rect.width - 1 - x, rect.height - 1 - y)
  return inset < iconLimits.clearMarginPt * rect.scale
}

function medianColor(pixels) {
  return [0, 1, 2].map((channel) =>
    percentile(
      pixels.map((pixel) => pixel.rgb[channel]),
      0.5
    )
  )
}

function percentile(values, fraction) {
  values.sort((a, b) => a - b)
  return values[Math.ceil(values.length * fraction) - 1]
}

function channelDistance(a, b) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
}

function collectInk(pixels, rect) {
  const remaining = new Set(
    pixels.filter((pixel) => pixel.strength > iconLimits.backgroundTolerance)
  )
  const minimum = Math.max(
    iconLimits.minimumComponentPixels,
    Math.ceil(iconLimits.minimumComponentPt2 * rect.scale ** 2)
  )
  const ink = []
  for (const start of remaining) {
    const group = connectedPixels(start, pixels, remaining, rect)
    if (group.length < minimum) continue
    if (!group.some((pixel) => pixel.strength >= iconLimits.minimumContrast)) continue
    for (const pixel of group) ink.push(pixel)
  }
  return ink
}

function connectedPixels(start, pixels, remaining, { width, height }) {
  const group = [start]
  remaining.delete(start)
  for (const { x, y } of group) {
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
      for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
        const neighbor = pixels[row * width + col]
        if (remaining.delete(neighbor)) group.push(neighbor)
      }
    }
  }
  return group
}

function inkMetrics(ink, rect) {
  if (!ink.length) return emptyMetrics()
  const contrast = percentile(
    ink.map((pixel) => pixel.strength),
    iconLimits.contrastPercentile
  )
  const core = ink.filter((pixel) => pixel.strength >= contrast)
  const outline = ink.filter((pixel) => pixel.strength >= contrast * iconLimits.outlineFraction)
  const bounds = inkBounds(outline, rect)
  const weight = inkWeight(ink, rect, contrast)
  const missing = contrast < iconLimits.minimumContrast || weight.inkArea < iconLimits.minimumInkPt2

  return {
    ...bounds,
    ...weight,
    missing,
    spill: outline.some((pixel) => inMargin(pixel, rect)),
    contrast,
    tint: medianColor(core)
  }
}

function emptyMetrics() {
  return {
    width: 0,
    height: 0,
    center: null,
    centroid: null,
    cropEdges: [],
    inkArea: 0,
    visualWeight: 0,
    missing: true,
    spill: false,
    contrast: 0,
    tint: null
  }
}

function inkBounds(outline, rect) {
  let left = rect.width
  let top = rect.height
  let right = 0
  let bottom = 0
  for (const { x, y } of outline) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + 1)
    bottom = Math.max(bottom, y + 1)
  }

  const cropEdges = []
  if (left === 0) cropEdges.push("left")
  if (right === rect.width) cropEdges.push("right")
  if (top === 0) cropEdges.push("top")
  if (bottom === rect.height) cropEdges.push("bottom")

  return {
    width: (right - left) / rect.scale,
    height: (bottom - top) / rect.scale,
    center: point(rect, (left + right) / 2, (top + bottom) / 2),
    cropEdges
  }
}

function inkWeight(ink, rect, contrast) {
  let strength = 0
  let coverage = 0
  let x = 0
  let y = 0
  for (const pixel of ink) {
    strength += pixel.strength
    coverage += Math.min(pixel.strength, contrast)
    x += (pixel.x + 0.5) * pixel.strength
    y += (pixel.y + 0.5) * pixel.strength
  }

  return {
    inkArea: coverage / (contrast * rect.scale ** 2),
    visualWeight: strength / (channelMax * rect.scale ** 2),
    centroid: point(rect, x / strength, y / strength)
  }
}

function point(rect, x, y) {
  return { x: (rect.x + x) / rect.scale, y: (rect.y + y) / rect.scale }
}
