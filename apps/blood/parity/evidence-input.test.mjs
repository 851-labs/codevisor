import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const readers = {
  compare: ["reference.png", "candidate.png"],
  controls: ["reference.json", "candidate.json"],
  transition: [],
  review: []
}

for (const [script, args] of Object.entries(readers)) {
  test(script + " rejects conflicting evidence before opening any captures", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "blood-evidence-"))
    t.after(() => rm(directory, { recursive: true, force: true }))
    const file = join(directory, "review.json")

    async function reject(bytes, reason) {
      await writeFile(file, bytes)
      const path = join(import.meta.dirname, script + ".mjs")
      const { stdout, stderr, status } = spawnSync(process.execPath, [path, ...args, file], {
        cwd: directory,
        encoding: "utf8"
      })
      assert.equal(status, 1)
      assert.match(stdout + stderr, reason)
    }

    await reject('{"regions":[{"max":0,"\\u006dax":255}]}', /Duplicate JSON key max/)
    const invalid = Buffer.from('{"reviewed":true,"event":"a"}')
    invalid[invalid.length - 3] = 255
    await reject(invalid, /UTF-?8/i)
  })
}
