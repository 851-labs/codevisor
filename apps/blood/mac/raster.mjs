import { imaging } from "./imaging.mjs"

export async function decode(original, maxWidth, maxHeight) {
  const { pixels, width, height } = imaging.decode(original, maxWidth, maxHeight)
  return { pixels, width, height, channels: 4 }
}

export async function clipboard(original) {
  return imaging.clipboard(original)
}

export async function resize(pixels, width, height, newWidth, newHeight) {
  return imaging.resize(pixels, width, height, newWidth, newHeight)
}
