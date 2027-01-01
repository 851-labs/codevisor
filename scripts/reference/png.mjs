import { crc32, deflateSync, inflateSync } from "node:zlib"

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const channelsOfColorType = { 2: 3, 3: 1, 6: 4 }
const opaque = 255

export const blank = (width, height, [red, green, blue]) => {
  const pixels = Buffer.alloc(width * height * 4)
  for (let at = 0; at < pixels.length; at += 4) pixels.set([red, green, blue, opaque], at)
  return { width, height, pixels }
}

export const paste = (into, image, left, top = 0) => {
  for (let y = 0; y < image.height; y++) {
    const from = y * image.width * 4
    image.pixels.copy(
      into.pixels,
      ((top + y) * into.width + left) * 4,
      from,
      from + image.width * 4
    )
  }
}

export const readPng = (file) => {
  const { header, data, palette, alpha } = chunksOf(file)
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  const channels = channelsOfColorType[header[9]]
  if (header[8] !== 8 || channels === undefined || header[12] !== 0) {
    throw new Error("Only plain PNG files with 8 bits for each color can be read")
  }
  const rows = unfiltered(inflateSync(data), width * channels, height, channels)
  const pixels = channels === 1 ? expandPalette(rows, palette, alpha) : withAlpha(rows, channels)
  return { width, height, pixels }
}

export const writePng = ({ width, height, pixels }) => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6], 8)
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4)
  }
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0))
  ])
}

function chunksOf(file) {
  if (!file.subarray(0, 8).equals(signature)) throw new Error("This is not a PNG file")
  const data = []
  let header
  let palette
  let alpha
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at)
    const kind = file.toString("latin1", at + 4, at + 8)
    const body = file.subarray(at + 8, at + 8 + length)
    if (kind === "IHDR") header = body
    if (kind === "PLTE") palette = body
    if (kind === "tRNS") alpha = body
    if (kind === "IDAT") data.push(body)
    at += length + 12
  }
  return { header, palette, alpha, data: Buffer.concat(data) }
}

function chunk(kind, body) {
  const named = Buffer.concat([Buffer.from(kind, "latin1"), body])
  const framed = Buffer.alloc(named.length + 8)
  framed.writeUInt32BE(body.length, 0)
  named.copy(framed, 4)
  framed.writeUInt32BE(crc32(named), named.length + 4)
  return framed
}

function unfiltered(raw, stride, height, step) {
  const rows = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const from = y * (stride + 1) + 1
    const to = y * stride
    for (let x = 0; x < stride; x++) {
      const left = x < step ? 0 : rows[to + x - step]
      const up = y === 0 ? 0 : rows[to + x - stride]
      const corner = x < step || y === 0 ? 0 : rows[to + x - stride - step]
      rows[to + x] = raw[from + x] + predicted(filter, left, up, corner)
    }
  }
  return rows
}

function predicted(filter, left, up, corner) {
  switch (filter) {
    case 0:
      return 0
    case 1:
      return left
    case 2:
      return up
    case 3:
      return (left + up) >> 1
    default:
      return nearest(left, up, corner)
  }
}

function nearest(left, up, corner) {
  const guess = left + up - corner
  const [toLeft, toUp, toCorner] = [left, up, corner].map((value) => Math.abs(guess - value))
  if (toLeft <= toUp && toLeft <= toCorner) return left
  if (toUp <= toCorner) return up
  return corner
}

function withAlpha(rows, channels) {
  if (channels === 4) return rows
  const pixels = Buffer.alloc((rows.length / 3) * 4, opaque)
  for (let pixel = 0; pixel < rows.length / 3; pixel++)
    rows.copy(pixels, pixel * 4, pixel * 3, pixel * 3 + 3)
  return pixels
}

function expandPalette(rows, palette, alpha) {
  if (!palette || palette.length % 3 !== 0) throw new Error("Missing or invalid PNG palette")
  const pixels = Buffer.alloc(rows.length * 4)
  for (let i = 0; i < rows.length; i++) {
    const index = rows[i]
    const offset = index * 3
    if (offset >= palette.length) throw new Error("PNG color index exceeds the palette")
    palette.copy(pixels, i * 4, offset, offset + 3)
    pixels[i * 4 + 3] = alpha?.[index] ?? opaque
  }
  return pixels
}
