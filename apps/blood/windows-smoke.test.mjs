import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const windowsOnly = { skip: process.platform !== "win32" }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "blood smoke "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, "checkout")
  const app = join(repo, "apps", "blood")
  mkdirSync(app, { recursive: true })
  mkdirSync(join(repo, "tmp"))
  const script = join(app, "windows-smoke.ps1")
  copyFileSync(new URL("./windows-smoke.ps1", import.meta.url), script)

  function reject(output, reason, ...flags) {
    const args = ["-NoProfile", "-NonInteractive", "-File", script, "-OutputDirectory", output]
    const result = spawnSync("powershell.exe", [...args, ...flags], { cwd: root, encoding: "utf8" })
    assert.ifError(result.error)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, reason)
  }

  return { root, repo, reject }
}

test(
  "smoke captures cannot reuse a directory or enter source through a junction",
  windowsOnly,
  (t) => {
    const { root, repo, reject } = fixture(t)
    const link = join(root, "alias")
    symlinkSync(repo, link, "junction")
    reject(join(repo, "tmp"), /outside the checkout/)
    reject(join(repo, "apps", "captures"), /outside the checkout/)
    reject(join(link, "captures"), /links or junctions/)
    reject(root, /must be new/)
    assert.deepEqual(new Set(readdirSync(repo)), new Set(["apps", "tmp"]))
  }
)

test("missing builds leave both allowed capture locations untouched", windowsOnly, (t) => {
  const { root, repo, reject } = fixture(t)
  const outside = join(root, "captures")
  const temporary = join(repo, "tmp", "captures")
  reject(outside, /build\. Build Blood/)
  reject(temporary, /build-dev\. Build Blood/, "-Dev")
  assert.equal(existsSync(outside), false)
  assert.equal(existsSync(temporary), false)
})
