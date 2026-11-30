import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { waitForExit } from "./child-processes.ts"
import { ephemeralPort, startLocalPostgres, type LocalPostgres } from "./local-postgres.ts"
import { ensurePostgresBinaries } from "./postgres-artifact.ts"

const repoRoot = resolve(import.meta.dirname, "../../..")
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

describe("local postgres", () => {
  it("stops a leftover server on the same data directory before starting again", async () => {
    const root = await mkdtemp(join(tmpdir(), "codevisor-postgres-"))
    scratch.push(root)
    const dataDirectory = join(root, "data")
    const leftover = await startIn(dataDirectory)

    const restarted = await startIn(dataDirectory)

    expect(await waitForExit(leftover.process)).toEqual({ code: 0, signal: null })
    expect(restarted.process.exitCode).toBeNull()
  })
})
