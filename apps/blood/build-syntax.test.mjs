import assert from "node:assert/strict"
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { macFlags, stamp } from "./build-syntax.mjs"

test("native builds use the Blood target when Node and Blood have different architectures", () => {
  assert.deepEqual(macFlags(["x86_64"], "arm64"), ["-arch", "x86_64", "-mmacosx-version-min=15.0"])
  assert.deepEqual(macFlags(["arm64"], "x64", "15.2.1"), [
    "-arch",
    "arm64",
    "-mmacosx-version-min=15.2.1"
  ])
  const universal = ["x86_64", "arm64"]
  assert.equal(macFlags(universal, "arm64")[1], "arm64")
  assert.equal(macFlags(universal, "x64")[1], "x86_64")
  assert.throws(() => macFlags(["i386"], "arm64"), /architecture/)
  assert.throws(() => macFlags(["arm64"], "arm64", "unknown"), /target/)
})

test("native archives depend on contents and tool settings including same-size edits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-syntax-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, "source.cpp")
  const settings = ["clang", "17", ["-arch", "arm64"]]
  writeFileSync(file, "a")
  utimesSync(file, 10, 10)
  const first = stamp(settings, [file])
  utimesSync(file, 20, 20)
  assert.equal(stamp(settings, [file]), first)
  assert.notEqual(stamp(["clang", "18", settings[2]], [file]), first)
  assert.notEqual(stamp(["clang", "17", ["-arch", "x86_64"]], [file]), first)
  writeFileSync(file, "b")
  utimesSync(file, 10, 10)
  assert.notEqual(stamp(settings, [file]), first)
})

test("a same-length change to the embedded material invalidates its native archive", () => {
  const settings = ["clang"]
  const archived = (shader, arch) =>
    stamp(settings, [], { bytes: Buffer.from(shader), flags: ["-arch", arch] })
  assert.notEqual(archived("fill", "arm64"), archived("blur", "arm64"))
  assert.notEqual(archived("fill", "arm64"), archived("fill", "x86_64"))
  assert.notEqual(stamp(settings, []), archived("", "arm64"))
})
