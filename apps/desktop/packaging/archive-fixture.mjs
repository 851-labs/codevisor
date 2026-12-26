import assert from "node:assert/strict"
import { crc32, inflateRawSync } from "node:zlib"

export function unpack(zip, withServer = false) {
  const end = zip.length - 22
  assert.equal(zip.readUInt32LE(end), 0x06054b50)
  const count = zip.readUInt16LE(end + 10)
  let cursor = zip.readUInt32LE(end + 16)
  assert.equal(cursor + zip.readUInt32LE(end + 12), end)
  const files = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(cursor), 0x02014b50)
    const length = zip.readUInt16LE(cursor + 28)
    const path = zip.toString("utf8", cursor + 46, cursor + 46 + length)
    if (!withServer)
      assert.match(path, /^Codevisor Rust Alpha(?:\.app)?(?:\/[A-Za-z0-9][\w. -]*)+$/)
    const local = zip.readUInt32LE(cursor + 42)
    assert.equal(zip.readUInt32LE(local), 0x04034b50)
    assert.equal(zip.readUInt16LE(local + 8), 8)
    assert.equal(zip.readUInt16LE(local + 12), 0x21)
    assert.equal(zip[cursor + 5], 3)
    assert.deepEqual(zip.subarray(local + 4, local + 28), zip.subarray(cursor + 6, cursor + 30))
    assert.equal(zip.toString("utf8", local + 30, local + 30 + length), path)
    const start = local + 30 + length + zip.readUInt16LE(local + 28)
    const bytes = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(cursor + 20)))
    assert.equal(bytes.length, zip.readUInt32LE(cursor + 24))
    assert.equal(crc32(bytes), zip.readUInt32LE(cursor + 16))
    assert.equal(files.has(path), false)
    files.set(path, { bytes, mode: zip.readUInt16LE(cursor + 40) })
    cursor += 46 + length + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32)
  }
  assert.equal(cursor, end)
  return files
}
