import assert from "node:assert/strict"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { freeKilledPostgresMemory, type SharedMemory } from "./postgres-memory.ts"

test.runIf(process.platform === "darwin")(
  "frees only recorded memory that nobody uses and its own Postgres made",
  async () => {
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
  }
)
