import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { appManifest, appSources } from "./app-source.mjs"

const root = join(import.meta.dirname, "..")
const source = readFileSync(join(root, "package.blood"), "utf8")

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
  for (const part of ["Security", "-DCODEVISOR_INSTALLED=1", "mac/Trust.m", "mac/Worker.m"]) {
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

test("isolated Blood app sources retain dependency locks and exclude tests and Node", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-app-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const stage = join(folder, "src")
  appSources(root, stage)
  assert.throws(() => appSources(root, stage))
  assert.equal(readFileSync(join(stage, "package.blood"), "utf8"), appManifest(source))
  for (const path of ["package.lock", "main.blood", "mac/installed.blood", "mac/Worker.m"]) {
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
