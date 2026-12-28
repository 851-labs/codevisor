import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { verifiedWindowsSDK, windowsCompile } from "./windows-build.mjs"

function fixture(t) {
  const cache = mkdtempSync(join(tmpdir(), "cv-sdk-"))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  const source = join(cache, "one")
  mkdirSync(source)
  const check = () => verifiedWindowsSDK(cache, [{ path: "pkg/ui", hash: "one" }])
  return { cache, source, check }
}

test("a changed SDK lock refuses the Windows build before contacting the compiler", (t) => {
  const { source } = fixture(t)
  writeFileSync(join(source, "package.lock"), "unreviewed")
  assert.throws(() => windowsCompile("missing", source, assert.fail), /review.*snapshot/i)
})

test("a cached path does not prove the identity of its Windows headers", (t) => {
  const { source, check } = fixture(t)
  assert.throws(check, /integrity/)
  mkdirSync(join(source, "win"))
  const header = join(source, "win", "types.h")
  writeFileSync(header, "v1")
  assert.throws(check, /integrity/)
  writeFileSync(header, "v2")
  assert.throws(check, /integrity/)
})

test("the Windows SDK snapshot rejects links to package directories", (t) => {
  const { cache, source, check } = fixture(t)
  const target = join(cache, "other")
  mkdirSync(target)
  symlinkSync(target, join(source, "nested"), "junction")
  assert.throws(check, /regular Blood SDK/)
})

test("case collisions across package snapshots cannot replace staged files", (t) => {
  const { cache, source } = fixture(t)
  writeFileSync(join(source, "a.h"), "1")
  mkdirSync(join(cache, "two"))
  writeFileSync(join(cache, "two", "A.h"), "2")
  const packages = [
    { hash: "one", path: "pkg/ui" },
    { hash: "two", path: "pkg/UI" }
  ]
  assert.throws(() => verifiedWindowsSDK(cache, packages), /Unexpected Windows SDK path/)
})

test("the offline launcher can load its input handlers without native Node add-ons", () => {
  const script = 'await import("./frame.mjs"); await import("./reader.mjs")'
  const result = spawnSync(process.execPath, ["--no-addons", "--input-type=module", "-e", script], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8"
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
})
