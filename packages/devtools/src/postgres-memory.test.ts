import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import {
  freeKilledPostgresMemory,
  rememberPostgresMemory,
  type SharedMemory
} from "./postgres-memory.ts"

test("frees only recorded memory that nobody uses and its own Postgres made", async () => {
  const records = await mkdtemp(join(tmpdir(), "codevisor-postgres-memory-"))
  onTestFinished(() => rm(records, { recursive: true, force: true }))
  for (const [id, pid] of Object.entries({ killed: 10, running: 20, reused: 30, gone: 40 }))
    await writeFile(join(records, id), String(pid))
  const present: ReadonlyArray<SharedMemory> = [
    { id: "killed", attached: 0, creator: 10 },
    { id: "running", attached: 7, creator: 20 },
    { id: "reused", attached: 0, creator: 31 },
    { id: "somebody-elses", attached: 0, creator: 50 }
  ]
  const removed: Array<string> = []

  await freeKilledPostgresMemory(records, {
    list: async () => present,
    remove: async (id) => removed.push(id)
  })

  assert.deepEqual(removed, ["killed"])
  assert.deepEqual(await readdir(records), ["running"])
})

test("frees the memory of a remembered server after it was killed", async () => {
  const folder = await mkdtemp(join(tmpdir(), "codevisor-postgres-memory-"))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const records = join(folder, "records")
  const pidFile = [
    "4242",
    folder,
    "1767139200",
    "5432",
    "",
    "127.0.0.1",
    "  5432001    65537",
    "ready"
  ]
  await writeFile(join(folder, "postmaster.pid"), pidFile.join("\n"))
  const removed: Array<string> = []

  await rememberPostgresMemory(folder, records)
  await freeKilledPostgresMemory(records, {
    list: async () => [{ id: "65537", attached: 0, creator: 4242 }],
    remove: async (id) => removed.push(id)
  })

  assert.deepEqual(removed, ["65537"])
  assert.deepEqual(await readdir(records), [])
})
