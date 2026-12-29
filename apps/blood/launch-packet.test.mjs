import assert from "node:assert/strict"
import { test } from "node:test"

import { launchPacket } from "./launch-packet.mjs"

test("a large launch keeps the file icon fallbacks without discarding the selected theme", () => {
  const extra = Array.from({ length: 24 }, () => Array(4096).fill(255))
  const navigation = { checkout: "x".repeat(900000), files: [[1]], dark_files: extra }
  const data = JSON.parse(launchPacket({ navigation, dark: true }))
  assert.equal(data.dark, true)
  assert.equal(data.navigation.dark_files, undefined)
  assert.deepEqual(data.navigation.files, navigation.files)
  assert.equal(data.navigation.checkout, navigation.checkout)
  assert.equal(navigation.dark_files.length, 24)
})

test("large snapshots preserve navigation within the UTF-8 byte limit", () => {
  const navigation = { checkout: "🌱".repeat(260000) }
  const data = JSON.parse(launchPacket({ navigation }))
  assert.deepEqual(data.navigation, navigation)
  navigation.checkout += "a".repeat(50000)
  assert.throws(() => launchPacket({ navigation }), /too large/)
})
