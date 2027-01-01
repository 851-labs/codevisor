import assert from "node:assert/strict"
import { test } from "node:test"
import { crc32, deflateSync } from "node:zlib"

import { readPng, writePng } from "./png.mjs"

const signature = [137, 80, 78, 71, 13, 10, 26, 10]

const chunk = (kind, body) => {
  const named = Buffer.concat([Buffer.from(kind), Buffer.from(body)])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(named))
  return Buffer.concat([length, named, sum])
}

const grayRamp = (filter, rows) =>
  Buffer.concat([
    Buffer.from(signature),
    chunk("IHDR", [0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]),
    chunk("IDAT", deflateSync(Buffer.from(rows.flatMap((row) => [filter, ...row])))),
    chunk("IEND", [])
  ])

const expected = [10, 20, 30, 255, 14, 24, 34, 255, 12, 22, 32, 255, 20, 30, 40, 255]

const filtered = {
  none: [0, [10, 20, 30, 14, 24, 34], [12, 22, 32, 20, 30, 40]],
  left: [1, [10, 20, 30, 4, 4, 4], [12, 22, 32, 8, 8, 8]],
  up: [2, [10, 20, 30, 14, 24, 34], [2, 2, 2, 6, 6, 6]],
  average: [3, [10, 20, 30, 9, 14, 19], [7, 12, 17, 7, 7, 7]],
  nearest: [4, [10, 20, 30, 4, 4, 4], [2, 2, 2, 6, 6, 6]]
}

for (const [name, [filter, ...rows]] of Object.entries(filtered)) {
  test(`reads rows filtered by ${name}`, () => {
    assert.deepEqual([...readPng(grayRamp(filter, rows)).pixels], expected)
  })
}

test("reads what it wrote", () => {
  const image = { width: 2, height: 2, pixels: Buffer.from(expected) }
  assert.deepEqual(readPng(writePng(image)), image)
})

const indexed = (index) =>
  Buffer.concat([
    Buffer.from(signature),
    chunk("IHDR", [0, 0, 0, 2, 0, 0, 0, 1, 8, 3, 0, 0, 0]),
    chunk("PLTE", [10, 20, 30, 40, 50, 60]),
    chunk("tRNS", [90]),
    chunk("IDAT", deflateSync(Buffer.from([1, index, 255]))),
    chunk("IEND", [])
  ])

test("unfilters palette indices before expanding colors and partial transparency", () => {
  assert.deepEqual([...readPng(indexed(1)).pixels], [40, 50, 60, 255, 10, 20, 30, 90])
})

test("rejects a color outside the PNG palette", () => {
  assert.throws(() => readPng(indexed(2)), /exceeds the palette/)
})
