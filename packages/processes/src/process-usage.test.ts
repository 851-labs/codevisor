import { spawn } from "node:child_process"
import { mkdtempSync, openSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { runningProcesses, withDescendants } from "./process-usage.js"

describe.runIf(process.platform === "linux")("running processes", () => {
  it("finds a command by the file it writes to, with the work of what it started", async () => {
    const file = join(realpathSync(mkdtempSync(join(tmpdir(), "process-usage-"))), "command.output")
    const child = spawn("sh", ["-c", "sh -c 'while :; do :; done' >/dev/null; true"], {
      stdio: ["ignore", openSync(file, "w"), "ignore"],
      detached: true
    })
    try {
      await expect
        .poll(async () => {
          const table = await runningProcesses()
          const writers = table
            .filter(({ writesTo }) => writesTo.includes(file))
            .map(({ pid }) => pid)
          const all = withDescendants(table, writers)
          return {
            isFound: writers.includes(child.pid!),
            hasWorked: all.some(({ pid, cpuSeconds }) => pid !== child.pid && cpuSeconds > 0.05)
          }
        })
        .toEqual({ isFound: true, hasWorked: true })
    } finally {
      process.kill(-child.pid!, "SIGKILL")
    }
  })

  it("is empty where there is no such folder", async () => {
    expect(await runningProcesses("/no-such-folder")).toEqual([])
  })
})
