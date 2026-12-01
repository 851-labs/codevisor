import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { runWatched } from "./swift-stall.mjs"

const isAlive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const scratch = (t) => {
  const directory = mkdtempSync(join(tmpdir(), "swift-stall-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test("a command that goes quiet is stopped with every descendant and leaves its diagnostics", async (t) => {
  const directory = scratch(t)
  const pidFile = join(directory, "grandchild.pid")
  const grandchild = `import os, time; os.setpgid(0, 0); open("${pidFile}", "w").write(str(os.getpid())); time.sleep(60)`
  const diagnostics = join(directory, "stall")

  const result = await runWatched("sh", ["-c", `echo started; python3 -c '${grandchild}' & wait`], {
    cwd: directory,
    quietLimit: 500,
    diagnostics,
    sampleSeconds: 1,
    lockFiles: [join(directory, ".lock")]
  })

  assert.equal(result.stalled, true)
  const stuck = Number(readFileSync(pidFile, "utf8"))
  assert.equal(isAlive(stuck), false)
  const summary = readFileSync(join(diagnostics, "summary.txt"), "utf8")
  assert.match(summary, /printed nothing for \d+s/)
  assert.match(summary, new RegExp(`\\b${stuck}\\b`))
  assert.match(summary, /no lock file/)
  assert.ok(existsSync(join(diagnostics, "processes.txt")))
})

test("a command that keeps printing runs to completion", async (t) => {
  const directory = scratch(t)

  const result = await runWatched(
    "sh",
    ["-c", "for tick in 1 2 3 4 5 6 7 8; do echo $tick; sleep 0.1; done"],
    { cwd: directory, quietLimit: 500, diagnostics: join(directory, "stall") }
  )

  assert.deepEqual([result.status, result.stalled], [0, false])
  assert.equal(existsSync(join(directory, "stall")), false)
})
