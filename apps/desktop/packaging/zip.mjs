import { closeSync, createReadStream, openSync, readFileSync, writeSync } from "node:fs"
import { pipeline } from "node:stream/promises"
import { createDeflateRaw, crc32, deflateRawSync } from "node:zlib"

const localHeaderSize = 30
const zipVersion = 20
const unix = 3
const utf8 = 0x800
const deflate = 8
const januaryFirst1980 = 0x21

export async function writeZip(path, entries) {
  if (entries.length >= 0xffff) throw new Error("Too many entries for ZIP32")
  const fd = openSync(path, "wx")
  try {
    const records = []
    let offset = 0
    for (const entry of entries) {
      const name = Buffer.from(entry.name)
      if (name.length > 0xffff) throw new Error("Package path exceeds the ZIP32 name limit")
      const start = offset + localHeaderSize + name.length
      const data = await compress(fd, entry, start)
      const header = localHeader(name, data)
      write(fd, header, offset)
      records.push(directoryRecord(header, entry.mode, offset))
      offset = start + data.compressed
    }
    const directory = Buffer.concat(records)
    write(fd, directory, offset)
    write(fd, endRecord(records.length, directory.length, offset), offset + directory.length)
  } finally {
    closeSync(fd)
  }
}

async function compress(fd, { path, link, size }, start) {
  if (link || size <= 64 * 1024) {
    const input = link ? Buffer.from(link) : readFileSync(path)
    const bytes = deflateRawSync(input)
    write(fd, bytes, start)
    return { crc: crc32(input), size: input.length, compressed: bytes.length }
  }
  const data = { crc: 0, size: 0, compressed: 0 }
  await pipeline(
    createReadStream(path),
    async function* checksum(source) {
      for await (const chunk of source) {
        data.size += chunk.length
        checkSize(data.size)
        data.crc = crc32(chunk, data.crc)
        yield chunk
      }
    },
    createDeflateRaw(),
    async (source) => {
      for await (const chunk of source) {
        write(fd, chunk, start + data.compressed)
        data.compressed += chunk.length
      }
    }
  )
  return data
}

function checkSize(bytes) {
  if (bytes >= 0xffffffff) throw new Error("Package exceeds the ZIP32 size limit")
}

function write(fd, bytes, position) {
  checkSize(position + bytes.length)
  let written = 0
  while (written < bytes.length) {
    const count = writeSync(fd, bytes, written, bytes.length - written, position + written)
    if (!count) throw new Error("Incomplete archive write")
    written += count
  }
}

function localHeader(name, data) {
  const header = Buffer.alloc(localHeaderSize + name.length)
  header.writeUInt32LE(0x04034b50)
  header.writeUInt16LE(zipVersion, 4)
  header.writeUInt16LE(utf8, 6)
  header.writeUInt16LE(deflate, 8)
  header.writeUInt16LE(januaryFirst1980, 12)
  header.writeUInt32LE(data.crc, 14)
  header.writeUInt32LE(data.compressed, 18)
  header.writeUInt32LE(data.size, 22)
  header.writeUInt16LE(name.length, 26)
  name.copy(header, localHeaderSize)
  return header
}

function directoryRecord(header, mode, offset) {
  const record = Buffer.alloc(46)
  record.writeUInt32LE(0x02014b50)
  record.writeUInt16LE((unix << 8) | zipVersion, 4)
  header.copy(record, 6, 4, localHeaderSize)
  record.writeUInt32LE((0o100000 | mode) * 65536, 38)
  record.writeUInt32LE(offset, 42)
  return Buffer.concat([record, header.subarray(localHeaderSize)])
}

function endRecord(count, length, offset) {
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(count, 8)
  end.writeUInt16LE(count, 10)
  end.writeUInt32LE(length, 12)
  end.writeUInt32LE(offset, 16)
  return end
}
