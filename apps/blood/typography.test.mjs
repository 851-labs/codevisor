import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { launchPacket, textPipeline } from "./typography.mjs"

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

test("large snapshots keep their data and fall back to standard text", () => {
  const navigation = { checkout: "🌱".repeat(260000) }
  const data = JSON.parse(launchPacket({ navigation }, "a".repeat(50000)))
  assert.equal(data.metal, "")
  assert.deepEqual(data.navigation, navigation)
  navigation.checkout += "a".repeat(50000)
  assert.throws(() => launchPacket({ navigation }, ""), /too large/)
})
