import { crc32 } from "node:zlib"

export const previewByteLimit = 1024 * 1024
export const imageByteLimit = 32 * 1024 * 1024
const imagePixelLimit = 48_000_000
const sourceEdge = 32768
export const pictureEdge = 2048

export function rasterType(data) {
  if (data.toString("hex", 0, 8) === "89504e470d0a1a0a") return "image/png"
  if (data.toString("hex", 0, 3) === "ffd8ff") return "image/jpeg"
  if (["GIF89a", "GIF87a"].includes(data.toString("latin1", 0, 6))) return "image/gif"
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP")
    return "image/webp"
  return undefined
}

function pair(n) {
  return String(n).padStart(2, "0")
}

export function pastedImageName() {
  const now = new Date()
  const date = [now.getFullYear(), pair(now.getMonth() + 1), pair(now.getDate())].join("-")
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pair).join(".")
  return `Pasted image ${date} at ${time}.png`
}

export function pastedPng(bytes, limit) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error("Expected a PNG Buffer")
  if (bytes.length > Math.min(limit, imageByteLimit)) throw new Error("Image is too large")

  const png = Buffer.alloc(bytes.length)
  png.set(bytes)
  if (rasterType(png) !== "image/png") throw new Error("Expected a PNG image")
  const flatten = checkPngChunks(png)
  return { png, flatten }
}

function pngChunk(png, offset) {
  if (offset + 12 > png.length) throw new Error("Incomplete PNG")
  const size = png.readUInt32BE(offset)
  const end = offset + 8 + size
  if (end + 4 > png.length) throw new Error("Truncated PNG chunk")
  if (crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end))
    throw new Error("Invalid PNG checksum")

  const type = png.toString("latin1", offset + 4, offset + 8)
  return { type, size, next: end + 4 }
}

const pngDepths = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16]
}

function pngHeader(png) {
  const header = pngChunk(png, 8)
  if (header.type !== "IHDR" || header.size !== 13) throw new Error("Invalid PNG header")
  checkPngDimensions(png.readUInt32BE(16), png.readUInt32BE(20))

  const depth = png[24]
  const color = png[25]
  const methods = png[26] === 0 && png[27] === 0 && png[28] <= 1
  if (!methods || !pngDepths[color]?.includes(depth)) throw new Error("Invalid PNG format")
  return { color, depth, next: header.next }
}

const pixelChunks = new Set(["tRNS", "sRGB", "gAMA", "cHRM", "sBIT", "pHYs"])

function checkPngChunks(png) {
  const header = pngHeader(png)
  let phase = "header"
  let offset = header.next
  let flatten = false
  let count = 0
  while (offset < png.length) {
    if (++count > 65536) throw new Error("Too many PNG chunks")
    const { type, size, next } = pngChunk(png, offset)
    offset = next
    if (type === "PLTE") {
      const allowed = phase === "header" && [2, 3, 6].includes(header.color)
      const entries = header.color === 3 ? 2 ** header.depth : 256
      const valid = allowed && size > 0 && size % 3 === 0 && size <= 3 * entries
      if (!valid) throw new Error("Invalid PNG palette")
      phase = "palette"
    } else if (type === "IDAT") {
      if (phase === "trailer") throw new Error("Separated PNG data")
      if (header.color === 3 && phase === "header") throw new Error("Missing PNG palette")
      phase = "pixels"
    } else if (type === "IEND") {
      const complete = phase === "pixels" || phase === "trailer"
      if (!complete || size || offset !== png.length) throw new Error("Invalid PNG ending")
      return flatten
    } else {
      if (!pixelChunks.has(type)) flatten = true
      if (!/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(type)) throw new Error("Invalid PNG chunk")
      if (phase === "pixels") phase = "trailer"
    }
  }
  throw new Error("Incomplete PNG")
}

function checkPngDimensions(width, height) {
  const longest = Math.max(width, height)
  const shortest = Math.min(width, height)
  const valid = shortest > 0 && longest <= sourceEdge && longest <= shortest * pictureEdge
  if (!valid || width * height > imagePixelLimit) throw new Error("Invalid PNG dimensions")
}
