import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { crc32 } from "node:zlib"

import { verifyIcon } from "./icon.mjs"

const icon = readFileSync(new URL("../brand/Preview.ico", import.meta.url))

test("all shipped Windows icon sizes have decodable artwork with transparent corners", () => {
  verifyIcon(icon)
  assert.throws(() => verifyIcon(icon.subarray(0, -14)), /PNG/)
})

test("a valid PNG checksum cannot mask a broken stream in one ICO image", () => {
  const damaged = Buffer.from(icon)
  const index = damaged.indexOf("IDAT", damaged.readUInt32LE(6 + 9 * 16 + 12))
  assert.ok(index > 4)
  const end = index + 4 + damaged.readUInt32BE(index - 4)
  damaged[index + 4] = 0
  damaged.writeUInt32BE(crc32(damaged.subarray(index, end)), end)
  assert.throws(() => verifyIcon(damaged), { code: "Z_DATA_ERROR" })
})
