import { spawn, type ChildProcess } from "node:child_process"
import { fileURLToPath } from "node:url"

import {
  listProcessIdentities,
  processTree,
  sameProcess,
  type ProcessIdentity
} from "@codevisor/processes"
import { describe, expect, it, onTestFinished } from "vitest"

import { ownedProcessesIn, reapRunnerProcesses } from "./runner-reaping.js"

const processes = fileURLToPath(import.meta.resolve("@codevisor/processes"))

const fakeRunner = `
import { spawn } from "node:child_process"
import { ownedProcesses, trackProcessTree, watchOwnedProcesses } from ${JSON.stringify(processes)}

watchOwnedProcesses(() => process.send({ type: "processes", processes: ownedProcesses() }))
spawn("/bin/sleep", ["301"], { stdio: "ignore" })
const harness = spawn("/bin/sh", ["-c", "/bin/sleep 302 & wait"], { detached: true, stdio: "ignore" })
await trackProcessTree(harness.pid)
const escaping = spawn(
  process.execPath,
  ["-e", "require('node:child_process').spawn('/bin/sleep', ['303'], { detached: true, stdio: 'ignore' }); setInterval(() => {}, 1e6)"],
  { detached: true, stdio: "ignore" }
)
await trackProcessTree(escaping.pid)
process.send({ type: "escaping", pid: escaping.pid })
setInterval(() => {}, 1e6)
`

const startRunner = (): {
  readonly runner: ChildProcess
  readonly holding: (count: number) => Promise<ReadonlyArray<ProcessIdentity>>
  readonly escaping: Promise<number>
} => {
  const runner = spawn(process.execPath, ["--input-type=module", "-e", fakeRunner], {
    detached: true,
    stdio: ["ignore", "ignore", "inherit", "ipc"]
  })
  let owned: ReadonlyArray<ProcessIdentity> = []
  const waiting = new Set<() => void>()
  const escaping = Promise.withResolvers<number>()
  runner.on("message", (message) => {
    if (typeof message === "object" && message !== null && "pid" in message)
      escaping.resolve(Number(message.pid))
    owned = ownedProcessesIn(message) ?? owned
    for (const check of waiting) check()
  })
  return {
    runner,
    escaping: escaping.promise,
    holding: (count) =>
      new Promise((resolve) => {
        const check = () => {
          if (owned.length < count) return

          waiting.delete(check)
          resolve(owned)
        }
        waiting.add(check)
      })
  }
}

const survivors = async (
  watched: ReadonlyArray<ProcessIdentity>
): Promise<ReadonlyArray<ProcessIdentity>> => {
  const table = await listProcessIdentities({ notBefore: performance.now() })
  return watched.filter((entry) => table.some((current) => sameProcess(entry, current)))
}

const killAll = (entries: ReadonlyArray<ProcessIdentity>): void => {
  for (const entry of entries) {
    try {
      process.kill(entry.pid, "SIGKILL")
    } catch {}
  }
}

describe("a runner that is killed outright", () => {
  it("leaves nothing it started running, however it was started", async () => {
    const { runner, holding, escaping } = startRunner()
    const runnerPid = runner.pid!
    const owned = await holding(4)
    const table = await listProcessIdentities({ notBefore: performance.now() })
    const started = [...processTree(table, [runnerPid], false), ...owned]
    onTestFinished(async () => killAll(await survivors(started)))
    expect(started.filter((entry) => entry.pgid === runnerPid)).toHaveLength(1)

    const exited = new Promise((resolve) => runner.once("exit", resolve))
    runner.kill("SIGKILL")
    await exited
    process.kill(await escaping, "SIGKILL")
    expect(await survivors(started)).not.toEqual([])

    await reapRunnerProcesses(runnerPid, owned)

    expect(await survivors(started)).toEqual([])
  }, 15_000)
})
