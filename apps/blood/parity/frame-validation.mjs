const maxCornerRadiusPt = 32
const blankPercent = 99

export function inspectFramePair(reference, candidate, scale) {
  const { width, height } = reference
  const radius = Math.min(maxCornerRadiusPt * scale, Math.floor((Math.min(width, height) - 1) / 2))
  let alphaMismatches = 0
  for (let i = 3; i < reference.data.length; i += 4) {
    if (reference.data[i] !== candidate.data[i]) alphaMismatches++
  }

  return {
    alphaMismatches,
    reference: inspectCapture(reference, radius),
    candidate: inspectCapture(candidate, radius)
  }
}

function inspectCapture(frame, radius) {
  const { data } = frame
  const histograms = Array.from({ length: 3 }, () => new Uint32Array(256))
  let opaqueInside = true
  let pixels = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) {
      if (!outsideCorner(frame, i, radius)) opaqueInside = false
      continue
    }
    pixels++
    histograms[0][data[i]]++
    histograms[1][data[i + 1]]++
    histograms[2][data[i + 2]]++
  }

  const blank = histograms.every((counts) => nearUniform(counts, pixels))
  return { opaqueInside, blank }
}

function nearUniform(counts, pixels) {
  for (let i = 1; i < counts.length; i++) {
    const adjacent = counts[i - 1] + counts[i]
    if (adjacent * 100 >= pixels * blankPercent) return true
  }
  return false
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
