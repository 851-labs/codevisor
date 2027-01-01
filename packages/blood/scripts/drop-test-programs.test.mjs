import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { dropTestPrograms } from "./drop-test-programs.mjs"

test("drop only the test programs of the store that ran", (t) => {
  const cache = mkdtempSync(join(tmpdir(), "drop-test-programs-"))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  const store = (name, physical_path, slot) => {
    const folder = join(cache, "v1/ws", name)
    for (const part of ["k2-tests/cohort/cb-1/spare", "k2-verdicts", "k2-cache/build"]) {
      mkdirSync(join(folder, "f47", part), { recursive: true })
    }
    writeFileSync(join(folder, "origin"), JSON.stringify({ physical_path, slot }))
    return (part) => existsSync(join(folder, "f47", part))
  }
  const ours = store("a", "/work/ours", null)
  const side = store("b", "/work/ours", "side-1")
  const other = store("c", "/work/other", null)
  mkdirSync(join(cache, "v1/ws/unfinished"))

  dropTestPrograms(cache, "/work/ours", "main")
  assert.equal(ours("k2-tests/cohort/cb-1"), false)
  assert.ok(ours("k2-verdicts") && ours("k2-cache/build"))
  assert.ok(side("k2-tests/cohort/cb-1") && other("k2-tests/cohort/cb-1"))

  dropTestPrograms(cache, "/work/ours", "side-1")
  assert.equal(side("k2-tests/cohort/cb-1"), false)
  assert.ok(other("k2-tests/cohort/cb-1"))
  dropTestPrograms(join(cache, "missing"), "/work/ours", "main")
})
