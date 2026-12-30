import { createRequire } from "node:module"

import { canLoadBridge, loadBridge } from "./dev-imaging.mjs"

export const canMarkup = canLoadBridge

export async function renderMarkup(original, instructions) {
  if (!canLoadBridge) throw new Error("Markup is unavailable")
  const addon = await loadBridge()
  return addon.markup(original, instructions)
}

const imagePixelLimit = 48_000_000
const requireFromServer = createRequire(new URL("../server/package.json", import.meta.url))

export async function decode(original, maxWidth, maxHeight) {
  const { data: pixels, info } = await oriented(original)
    .resize(maxWidth, maxHeight, { fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width, height, channels } = info
  return { pixels, width, height, channels }
}

export async function clipboard(original) {
  return oriented(original).toColourspace("srgb").png().toBuffer()
}

export async function resize(pixels, width, height, newWidth, newHeight) {
  return sharp(pixels, { raw: { width, height, channels: 4 } })
    .resize(newWidth, newHeight, { fit: "fill" })
    .raw()
    .toBuffer()
}

function oriented(original) {
  return sharp(original, { limitInputPixels: imagePixelLimit }).autoOrient()
}

function sharp(input, options) {
  return requireFromServer("sharp")(input, options)
}
