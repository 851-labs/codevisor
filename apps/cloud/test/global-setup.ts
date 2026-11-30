import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import path from "node:path"

import {
  ephemeralPort,
  startLocalPostgres,
  type LocalPostgres
} from "@codevisor/devtools/local-postgres"
import { ensurePostgresBinaries } from "@codevisor/devtools/postgres-artifact"
import type { TestProject } from "vitest/node"

import { migrateDatabase } from "../scripts/migrate-database.ts"
import { cloudTestTemplate } from "./database-names.ts"

const repoRoot = path.resolve(import.meta.dirname, "../../..")
const runsRoot = path.join(repoRoot, "tmp", "cloud-test-postgres")
const startAttempts = 3
const abandonedAfterMs = 60 * 60 * 1000

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  await removeAbandonedRuns()
  const dataDirectory = await mkdtemp(path.join(runsRoot, "run-"))
  const server = await startServer(dataDirectory)
  try {
    await createTemplate(server)
  } catch (cause) {
    await stopRun(server, dataDirectory)
    throw cause
  }
  project.provide("cloudTestDatabase", { adminUrl: server.url("postgres") })
  return () => stopRun(server, dataDirectory)
}

const startServer = async (dataDirectory: string, attempt = 1): Promise<LocalPostgres> => {
  const binaries = await ensurePostgresBinaries(repoRoot)
  try {
    const port = await ephemeralPort()
    return await startLocalPostgres({ binaries, dataDirectory, port, durability: "disposable" })
  } catch (cause) {
    if (attempt >= startAttempts) throw cause
    return startServer(dataDirectory, attempt + 1)
  }
}

const createTemplate = async (server: LocalPostgres): Promise<void> => {
  const { Client } = await import("pg")
  const admin = new Client({ connectionString: server.url("postgres") })
  await admin.connect()
  await admin.query(createTemplateSql)
  await admin.end()
  await migrateDatabase(server.url(cloudTestTemplate))
}

const stopRun = async (server: LocalPostgres, dataDirectory: string): Promise<void> => {
  await server.stop()
  await rm(dataDirectory, { recursive: true, force: true })
}

const removeAbandonedRuns = async (): Promise<void> => {
  await mkdir(runsRoot, { recursive: true })
  for (const name of await readdir(runsRoot)) {
    const run = path.join(runsRoot, name)
    if (await isAbandoned(run)) await rm(run, { recursive: true, force: true })
  }
}

const isAbandoned = async (run: string): Promise<boolean> => {
  const modified = (await stat(run)).mtimeMs
  if (Date.now() - modified < abandonedAfterMs) return false

  const lockFile = await readFile(path.join(run, "postmaster.pid"), "utf8").catch(() => "")
  const pid = Number.parseInt(lockFile.split("\n")[0] ?? "", 10)
  return !Number.isInteger(pid) || !isAlive(pid)
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const createTemplateSql = `CREATE DATABASE "${cloudTestTemplate}"`

declare module "vitest" {
  export interface ProvidedContext {
    cloudTestDatabase: { adminUrl: string }
  }
}
