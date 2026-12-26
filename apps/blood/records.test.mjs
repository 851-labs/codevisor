import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { worktreeRecord } from "./worktree.mjs"

test("require matching local startup records before reading any worktree data", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-records-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const data = join(dir, "tmp", ".codevisor", "data")
  mkdirSync(data, { recursive: true })
  const port = { pid: 42, bootId: "boot", port: 3123 }
  const path = join(data, "server-port.json")
  const startup = join(data, "server-startup.json")
  writeFileSync(path, JSON.stringify(port))
  for (const patch of [{ pid: 99 }, { bootId: "other" }]) {
    writeFileSync(startup, JSON.stringify({ ...port, ...patch }))
    assert.throws(() => worktreeRecord(dir))
  }
  writeFileSync(startup, JSON.stringify(port))
  assert.deepEqual(worktreeRecord(dir), port)
  writeFileSync(startup, " ".repeat(16385) + JSON.stringify(port))
  assert.throws(() => worktreeRecord(dir))
})

test("reject a redirected worktree data directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-link-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dest = join(dir, "other")
  mkdirSync(dest)
  symlinkSync(dest, join(dir, "tmp"), "junction")
  assert.throws(() => worktreeRecord(dir), /Invalid worktree data directory/)
})
