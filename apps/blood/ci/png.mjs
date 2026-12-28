import { crc32, inflateSync } from "node:zlib"

const signature = Buffer.from("89504e470d0a1a0a", "hex")

export function decodePng(bytes, capture) {
  if (!bytes.subarray(0, signature.length).equals(signature))
    throw new Error("Invalid PNG signature")
  const data = []
  let channels
  let previous
  let offset = signature.length
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset)
    const end = offset + 8 + size
    if (end + 4 > bytes.length) throw new Error("Truncated PNG chunk")
    const type = bytes.toString("latin1", offset + 4, offset + 8)
    const chunk = bytes.subarray(offset + 8, end)
    if (crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end))
      throw new Error(`Invalid PNG checksum for ${type}`)
    offset = end + 4

    if (!previous) {
      if (type !== "IHDR") throw new Error("Missing PNG header")
      channels = checkHeader(chunk, capture)
    } else if (type === "IDAT") {
      if (data.length && previous !== "IDAT") throw new Error("Separated PNG data")
      data.push(chunk)
    } else if (type === "IEND") {
      const complete = size === 0 && offset === bytes.length && data.length > 0
      if (!complete) throw new Error("Invalid PNG ending")
      return decodeRows(Buffer.concat(data), capture, channels)
    } else if (!ancillaryChunk(type)) {
      throw new Error(`Unexpected PNG chunk: ${type}`)
    }
    previous = type
  }
  throw new Error("Incomplete PNG")
}

function ancillaryChunk(type) {
  return (
    /^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(type) && !["tRNS", "acTL", "fcTL", "fdAT"].includes(type)
  )
}

function checkHeader(header, { width, height, name }) {
  const matches =
    header.length === 13 && header.readUInt32BE() === width && header.readUInt32BE(4) === height
  if (!matches) throw new Error(`Expected ${name} dimensions of ${width}x${height}`)
  const supported = header[8] === 8 && [2, 6].includes(header[9]) && header.readUIntBE(10, 3) === 0
  if (!supported) throw new Error("Expected non-interlaced 8-bit RGB or RGBA PNG")
  return header[9] === 2 ? 3 : 4
}

function decodeRows(compressed, { width, height }, channels) {
  const stride = 1 + width * channels
  const length = stride * height
  const { buffer, engine } = inflateSync(compressed, { maxOutputLength: length, info: true })
  const complete = buffer.length === length && engine.bytesWritten === compressed.length
  if (!complete) throw new Error("Invalid PNG data length")

  for (let row = 0; row < length; row += stride) {
    const filter = buffer[row]
    if (filter > 4) throw new Error("Invalid PNG row filter")
    if (!filter) continue
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + channels ? buffer[i - channels] : 0
      const above = row ? buffer[i - stride] : 0
      const hasCorner = row > 0 && i > row + channels
      const corner = hasCorner ? buffer[i - stride - channels] : 0
      buffer[i] += prediction(filter, left, above, corner)
    }
  }
  return { buffer, stride, channels }
}

function prediction(filter, left, above, corner) {
  if (filter === 1) return left
  if (filter === 2) return above
  if (filter === 3) return Math.floor((left + above) / 2)
  const a = Math.abs(above - corner)
  const b = Math.abs(left - corner)
  const c = Math.abs(left + above - 2 * corner)
  const nearestLeft = a <= b && a <= c
  if (nearestLeft) return left
  return b <= c ? above : corner
}
