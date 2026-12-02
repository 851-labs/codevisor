import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { processIdentity } from "../packages/processes/src/index.mjs"
import { runRetryingStall, runWatched } from "./swift-stall.mjs"

const inGitHubActions = (t) => {
  const previous = process.env.GITHUB_ACTIONS
  process.env.GITHUB_ACTIONS = "true"
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = previous
  })
  return t.mock.method(console, "log", () => {})
}

const annotations = (log, level) =>
  log.mock.calls.map((call) => call.arguments[0]).filter((line) => line.startsWith(`::${level} `))

const retried = (directory, script) =>
  runRetryingStall("sh", ["-c", `echo run >> runs; ${script}`], {
    cwd: directory,
    quietLimit: 500,
    diagnostics: join(directory, "stall"),
    sampleSeconds: 1
  })

const runCount = (directory) =>
  readFileSync(join(directory, "runs"), "utf8").trim().split("\n").length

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

  const result = await runWatched(
    "sh",
    ["-c", `echo started; python3 -c '${grandchild}' >/dev/null 2>&1 & wait`],
    {
      cwd: directory,
      quietLimit: 500,
      diagnostics,
      sampleSeconds: 1,
      lockFiles: [join(directory, ".lock")]
    }
  )

  assert.equal(result.stalled, true)
  const stuck = Number(readFileSync(pidFile, "utf8"))
  assert.equal(await processIdentity(stuck), undefined)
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

test("a stalled command is retried once with a warning naming it and its kept diagnostics", async (t) => {
  const directory = scratch(t)
  const log = inGitHubActions(t)

  const result = await retried(
    directory,
    "if [ -e marker ]; then echo done; else touch marker; sleep 60; fi"
  )

  assert.deepEqual([result.status, result.stalled, result.retried], [0, false, true])
  assert.equal(runCount(directory), 2)
  const firstAttempt = join(directory, "stall", "attempt-1")
  assert.ok(existsSync(join(firstAttempt, "summary.txt")))
  assert.equal(existsSync(join(directory, "stall", "attempt-2")), false)
  const [warning, ...others] = annotations(log, "warning")
  assert.deepEqual(others, [])
  assert.match(
    warning,
    /^::warning title=swift:test stalled, retrying once::sh -c echo run >> runs;/
  )
  assert.ok(warning.includes(firstAttempt))
})

test("a command that stalls again on its retry is not run a third time", async (t) => {
  const directory = scratch(t)
  const log = inGitHubActions(t)

  const result = await retried(directory, "sleep 60")

  assert.deepEqual([result.stalled, result.retried], [true, true])
  assert.equal(runCount(directory), 2)
  assert.ok(existsSync(join(directory, "stall", "attempt-1", "summary.txt")))
  assert.ok(existsSync(join(directory, "stall", "attempt-2", "summary.txt")))
  assert.equal(annotations(log, "warning").length, 1)
})

test("a command that fails without stalling is not retried", async (t) => {
  const directory = scratch(t)
  const log = inGitHubActions(t)

  const result = await retried(directory, "echo broken; exit 3")

  assert.deepEqual([result.status, result.stalled, result.retried], [3, false, false])
  assert.equal(runCount(directory), 1)
  assert.equal(existsSync(join(directory, "stall")), false)
  assert.deepEqual(annotations(log, "warning"), [])
})
