import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { startCloudDevDatabase, type CloudDevDatabase } from "./dev-cloud-database.ts"
import { developmentLayout } from "./dev-layout.ts"

const realRepoRoot = resolve(import.meta.dirname, "../../..")
const scratch: Array<string> = []
const started: Array<CloudDevDatabase> = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(started.splice(0).map((database) => database.stop()))
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

const worktree = async (withPins: boolean): Promise<string> => {
  const repoRoot = await mkdtemp(join(tmpdir(), "codevisor-dev-cloud-database-"))
  scratch.push(repoRoot)
  await mkdir(join(repoRoot, "scripts"))
  if (withPins)
    await copyFile(
      join(realRepoRoot, "scripts", "postgres.lock.json"),
      join(repoRoot, "scripts", "postgres.lock.json")
    )
  return repoRoot
}

const start = async (repoRoot: string) => {
  const database = await startCloudDevDatabase({
    instanceHash: "abcdef1234",
    layout: developmentLayout(repoRoot, {}),
    repoRoot
  })
  if (database !== undefined) started.push(database)
  return database
}

describe("cloud dev database", () => {
  it("keeps the runner going, and says why, when Postgres can't start", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)

    expect(await start(await worktree(false))).toBeUndefined()
    expect(errors).toHaveBeenCalledWith(expect.stringMatching(/^Cloud dev database unavailable/))
  })

  it("keeps the worktree's database running when its migrations fail", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const repoRoot = await worktree(true)

    const database = await start(repoRoot)

    expect(database?.connectionString).toMatch(
      /^postgres:\/\/postgres:postgres@127\.0\.0\.1:2\d{4}\/postgres$/
    )
    expect(errors).toHaveBeenCalledWith(
      expect.stringMatching(/^Cloud dev database migrations failed/)
    )
    expect((await stat(join(repoRoot, "tmp", "postgres", "PG_VERSION"))).isFile()).toBe(true)
  })
})
