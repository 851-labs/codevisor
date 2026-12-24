import { crc32 } from "node:zlib"

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex")
const icnsHeaderSize = 8
const icoHeaderSize = 6
const icoEntrySize = 16

export function pngIcon(bytes, size) {
  if (!validHeader(bytes, size) || !completePng(bytes)) {
    throw new Error(`Expected a ${size}×${size} RGBA Codevisor PNG`)
  }
  return { bytes, size }
}

export function macIcon(bytes) {
  const icon = pngIcon(bytes, 256)
  return icnsChunk("icns", icnsChunk("ic08", icon.bytes))
}

export function windowsIcon(icons) {
  const header = Buffer.alloc(icoHeaderSize + icons.length * icoEntrySize)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(icons.length, 4)

  let offset = header.length
  for (const [index, { bytes, size }] of icons.entries()) {
    const entry = icoHeaderSize + index * icoEntrySize
    const dimension = size === 256 ? 0 : size
    header.writeUInt8(dimension, entry)
    header.writeUInt8(dimension, entry + 1)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(bytes.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += bytes.length
  }
  return Buffer.concat([header, ...icons.map((icon) => icon.bytes)])
}

function icnsChunk(type, bytes) {
  const header = Buffer.alloc(icnsHeaderSize)
  header.write(type)
  header.writeUInt32BE(header.length + bytes.length, 4)
  return Buffer.concat([header, bytes])
}

function validHeader(bytes, size) {
  return (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(pngSignature) &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString("latin1", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(16) === size &&
    bytes.readUInt32BE(20) === size &&
    bytes[24] === 8 &&
    bytes[25] === 6
  )
}

function completePng(bytes) {
  let offset = pngSignature.length
  let hasPixels = false
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset)
    const type = bytes.toString("latin1", offset + 4, offset + 8)
    const end = offset + 8 + size
    if (end + 4 > bytes.length) return false
    if (crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return false
    offset = end + 4
    if (type === "IDAT" && size > 0) hasPixels = true
    if (type === "IEND") return hasPixels && size === 0 && offset === bytes.length
  }
  return false
}
