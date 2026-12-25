const validSize = (size) => Number.isInteger(size) && size > 0 && size <= 2048

export function markupBounds(width, height) {
  if (!validSize(width) || !validSize(height)) return null
  return {
    width: `min(100vw, ${(100 * width) / height}vh)`,
    height: `min(100vh, ${(100 * height) / width}vw)`
  }
}

export function frameSize(width, height, markup) {
  if (markup) return markup
  const scale = Math.min(1, 2048 / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}
