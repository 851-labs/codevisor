import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { launchPacket, macTypography, textPipeline } from "./typography.mjs"

test("missing typography tooling resolves to the built-in renderer without blocking startup", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-no-compiler-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pending = macTypography(join(dir, "missing"), dir)
  assert.ok(pending instanceof Promise)
  assert.equal(await pending, "")
})

test("unrecognized UI sources leave Blood's built-in text renderer in place", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-ui-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mac = join(dir, "mac")
  mkdirSync(mac)
  writeFileSync(join(mac, "shaders.metal.inc"), "txb_text_coverage(cov, luminance, pol)")
  writeFileSync(join(mac, "ui_types.metal.inc"), "unknown")
  assert.equal(textPipeline(dir), "")
})

test("only the launcher's local typography can configure the renderer", () => {
  const navigation = { metal: "untrusted", workspaces: [] }
  const data = JSON.parse(launchPacket({ navigation, metal: "other" }, "local"))
  assert.equal(data.metal, "local")
  assert.deepEqual(data.navigation, navigation)
})

test("a large launch keeps the file icon fallbacks without discarding the selected theme", () => {
  const extra = Array.from({ length: 24 }, () => Array(4096).fill(255))
  const navigation = { checkout: "x".repeat(900000), files: [[1]], dark_files: extra }
  const data = JSON.parse(launchPacket({ navigation, dark: true }, "metal"))
  assert.equal(data.dark, true)
  assert.equal(data.navigation.dark_files, undefined)
  assert.deepEqual(data.navigation.files, navigation.files)
  assert.equal(data.navigation.checkout, navigation.checkout)
  assert.equal(navigation.dark_files.length, 24)
  assert.equal(data.metal, "metal")
})

test("large snapshots keep their data and fall back to standard text", () => {
  const navigation = { checkout: "🌱".repeat(260000) }
  const data = JSON.parse(launchPacket({ navigation }, "a".repeat(50000)))
  assert.equal(data.metal, "")
  assert.deepEqual(data.navigation, navigation)
  navigation.checkout += "a".repeat(50000)
  assert.throws(() => launchPacket({ navigation }, ""), /too large/)
})
