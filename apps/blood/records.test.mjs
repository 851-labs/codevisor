import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { worktreeRecord } from "./records.mjs"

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

test("a failed second start cannot displace a verified owner or authorize a different boot", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blood-lease-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const data = join(dir, "tmp", ".codevisor", "data")
  mkdirSync(data, { recursive: true })
  const databasePath = join(data, "codevisor-server.sqlite")
  const ownerPath = databasePath + ".server-owner.json"
  const record = { pid: process.pid, bootId: "live", port: 3123 }
  const owner = { ...record, databasePath, appOwned: false }
  const startup = join(data, "server-startup.json")
  const other = { bootId: "other", pid: 2147483647, stage: "acquiringDatabase", state: "failed" }
  writeFileSync(join(data, "server-port.json"), JSON.stringify(record))
  writeFileSync(startup, JSON.stringify(other))
  assert.throws(() => worktreeRecord(dir))
  for (const patch of [
    { pid: 1 },
    { bootId: "another" },
    { databasePath: "foreign" },
    { appOwned: true }
  ]) {
    writeFileSync(ownerPath, JSON.stringify({ ...owner, ...patch }))
    assert.throws(() => worktreeRecord(dir))
  }
  writeFileSync(ownerPath, JSON.stringify(owner))
  assert.deepEqual(worktreeRecord(dir), record)
  for (const patch of [
    { pid: process.pid },
    { state: "running" },
    { stage: "migrating" },
    { pid: -1 }
  ]) {
    writeFileSync(startup, JSON.stringify({ ...other, ...patch }))
    assert.throws(() => worktreeRecord(dir))
  }
})
