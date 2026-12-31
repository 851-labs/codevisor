import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { waitForExit } from "./child-processes.ts"
import { captureCommand } from "./commands.ts"
import { ephemeralPort, startLocalPostgres, type LocalPostgres } from "./local-postgres.ts"
import { ensurePostgresBinaries } from "./postgres-artifact.ts"
import { parseSharedMemory } from "./postgres-memory.ts"

const repoRoot = resolve(import.meta.dirname, "../../..")
const twoStartsMs = 30_000
const started: Array<LocalPostgres> = []
const scratch: Array<string> = []

afterEach(async () => {
  await Promise.all(started.splice(0).map((server) => server.stop()))
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

const startIn = async (dataDirectory: string): Promise<LocalPostgres> => {
  const server = await startLocalPostgres({
    binaries: await ensurePostgresBinaries(repoRoot),
    dataDirectory,
    port: await ephemeralPort(),
    durability: "disposable"
  })
  started.push(server)
  return server
}

describe("local postgres", { timeout: twoStartsMs }, () => {
  it("stops a leftover server on the same data directory before starting again", async () => {
    const root = await mkdtemp(join(tmpdir(), "codevisor-postgres-"))
    scratch.push(root)
    const dataDirectory = join(root, "data")
    const leftover = await startIn(dataDirectory)

    const restarted = await startIn(dataDirectory)

    expect(await waitForExit(leftover.process)).toEqual({ code: 0, signal: null })
    expect(restarted.process.exitCode).toBeNull()
  })

  it.runIf(process.platform === "darwin")(
    "frees the shared memory of a killed server before the next one starts",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "codevisor-postgres-"))
      scratch.push(root)
      const killed = await startIn(join(root, "killed"))
      killed.process.kill("SIGKILL")
      await waitForExit(killed.process)
      const leftBy = async () => {
        const memory = parseSharedMemory(await captureCommand("/usr/bin/ipcs", ["-a", "-m"]))
        return memory.filter(({ creator }) => creator === killed.process.pid)
      }
      await expect.poll(async () => (await leftBy()).map(({ attached }) => attached)).toEqual([0])

      await startIn(join(root, "next"))

      expect(await leftBy()).toEqual([])
    }
  )
})
