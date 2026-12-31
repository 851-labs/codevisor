import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { appManifest, appSources } from "./app-source.mjs"

const root = join(import.meta.dirname, "..")
const source = readFileSync(join(root, "package.blood"), "utf8")

const data = (folder, file) => readFileSync(join(folder, file), "utf8")

test("installed application binds only the Mac link to its local reader and selector", () => {
  const manifest = appManifest(source)
  assert.ok(manifest.includes('entry: "codevisor.installed.main"'))
  assert.equal(manifest.split("linux: Link")[1], source.split("linux: Link")[1])
  const entry = readFileSync(join(root, "mac/installed.blood"), "utf8")
  const required = Array.from(entry.matchAll(/= "(codevisor_\w+)"/g), ([, name]) => name)
  assert.equal(required.length, 5)
  for (const name of required) {
    assert.ok(!source.includes('"' + name + '"'))
    assert.equal(manifest.split('"' + name + '"').length, 2)
  }
  for (const part of [
    "Security",
    "ServiceManagement",
    "mac/LoginItem.m",
    "mac/CloudIdentity.m",
    "mac/ResetFiles.m",
    "mac/DeviceReset.m",
    "-DCODEVISOR_INSTALLED=1",
    "mac/Trust.m",
    "mac/Worker.m"
  ]) {
    assert.ok(manifest.includes('"' + part + '"'))
    assert.ok(!source.includes('"' + part + '"'))
  }
})

test("staging aborts when entry or native manifest layout is ambiguous", () => {
  for (const token of ["codevisor.main", "symbols:", "macos: Link", "c_flags:", "frameworks:"]) {
    assert.throws(() => appManifest(source.replace(token, "changed")), /manifest/)
  }
  assert.throws(() => appManifest(source + source), /manifest/)
  for (const key of ["macos: Link {", "linux: Link {"])
    assert.throws(() => appManifest(source + key), /manifest/)
})

test("installed sources use the Giftapfel workspace and exclude tests and Node", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-app-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const stage = join(folder, "src")
  appSources(root, stage)
  const manifest = readFileSync(join(stage, "package.blood"), "utf8")
  assert.match(manifest, /name: "giftapfel", allow_ffi: true/)
  assert.match(manifest, /name: "kit", allow_ffi: true/)
  assert.equal(manifest.split("ffi: .Some")[1], appManifest(source).split("ffi: .Some")[1])
  assert.equal(existsSync(join(stage, "package.lock")), false)
  for (const path of ["main.blood", "mac/installed.blood", "mac/Worker.m"]) {
    assert.deepEqual(readFileSync(join(stage, path)), readFileSync(join(root, path)))
  }
  const links = appManifest(source).split("macos: Link {")[1].split("linux: Link {")[0]
  const native = JSON.parse(links.match(/c_sources: (\[[^\]]+\])/)[1])
  for (const name of native) assert.ok(existsSync(join(stage, name)), name)
  assert.ok(!existsSync(join(stage, "mac/package.blood")))
  const files = readdirSync(stage, { recursive: true })
  assert.deepEqual(
    files.filter((file) => /test|\.mjs$/i.test(file)),
    []
  )
})

test("Mac preview and installed app share Giftapfel controls and isolate the local worker", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-kit-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preview = join(dir, "preview")
  const installed = join(dir, "app")
  appSources(root, preview, false)
  appSources(root, installed, true)
  for (const name of [
    "platform_ui.blood",
    "panel_inputs.blood",
    "gift_forms.blood",
    "gift_theme.blood",
    "panel_gloss.blood",
    "gift_palette.blood",
    "glass_surface.blood",
    "sidebar_glass.blood"
  ]) {
    assert.equal(data(preview, name), data(installed, name))
    assert.equal(data(preview, name), data(join(root, "mac/kit"), name))
  }
  for (const file of [
    "form_controls.blood",
    "switch_thumb.blood",
    "portable_theme.blood",
    "toolbar.blood",
    "mac/installed.blood",
    "mac/Host.m",
    "mac/CloudIdentity.m",
    "mac/CloudIdentity.h",
    "mac/ResetFiles.m",
    "mac/DeviceReset.m",
    "mac/LoginItem.m"
  ]) {
    assert.equal(existsSync(join(preview, file)), false)
  }
  assert.match(data(preview, "panel_inputs.blood"), /kit\.segmented\(/)
  assert.match(data(preview, "gift_theme.blood"), /kit\.segmented\(/)
  assert.match(data(preview, "gift_forms.blood"), /kit\.switch\(/)
  assert.match(data(preview, "platform_ui.blood"), /v\.moves_window\(/)
  assert.match(data(preview, "gift_modes_tests.blood"), /press_is_free/)
  assert.doesNotMatch(
    data(preview, "package.blood"),
    /codevisor\.installed|codevisor_start_reader|CODEVISOR_INSTALLED/
  )
  assert.match(data(installed, "package.blood"), /codevisor\.installed\.main/)
})

test("only Ghostty-enabled Mac stages link the live terminal", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-terminal-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const header = join(root, "mac/kit/terminal_surface.h")
  for (const installed of [false, true]) {
    const output = join(dir, installed ? "installed" : "development")
    appSources(root, output, installed, { header })
    const text = data(output, "package.blood")
    const mac = text.split("macos: Link {")[1].split("linux: Link {")[0]
    assert.match(mac, /"codevisor_ghostty"/)
    assert.equal(mac.split('"Security"').length, 2)
    assert.ok(!mac.includes('"terminal_stub.c"'))
    assert.ok(!mac.includes('"voice_stub.c"'))
    assert.ok(mac.includes('"voice_audio.m"'))
    assert.equal(data(output, "voice_audio.m"), data(join(root, "mac/kit"), "voice_audio.m"))
    assert.match(data(output, "voice_peer.h"), /installVoicePeer/)
    assert.equal(data(output, "ghostty.h"), readFileSync(header, "utf8"))
    assert.equal(text.split("linux: Link {")[1], source.split("linux: Link {")[1])
    for (const part of ["host", "keyboard", "ghostty", "surface", "drop"]) {
      const file = "terminal_" + part + ".m"
      assert.match(mac, new RegExp(file))
      assert.equal(data(output, file), data(join(root, "mac/kit"), file))
    }
    appSources(root, output, installed)
    assert.ok(!existsSync(join(output, "ghostty.h")))
    assert.ok(!existsSync(join(output, "terminal_host.m")))
    assert.ok(!existsSync(join(output, "voice_audio.m")))
    assert.ok(!existsSync(join(output, "voice_peer.h")))
    assert.ok(!existsSync(join(output, "voice_pill.m")))
    assert.ok(!existsSync(join(output, "voice_pill.h")))
    assert.equal(data(output, "voice_preview.m"), data(root, "voice_preview.m"))
    assert.equal(data(output, "voice_stub.c"), data(root, "voice_stub.c"))
    assert.ok(!data(output, "package.blood").includes("codevisor_ghostty"))
    assert.equal(data(output, "terminal_stub.c"), data(root, "terminal_stub.c"))
  }
})
