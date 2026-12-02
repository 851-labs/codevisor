import { join } from "node:path"

import { runCommand } from "./commands.ts"
import type { DevelopmentLayout } from "./dev-layout.ts"
import { startLocalPostgres, type LocalPostgres } from "./local-postgres.ts"
import { findAvailablePort } from "./ports.ts"
import { ensurePostgresBinaries } from "./postgres-artifact.ts"

export interface CloudDevDatabase {
  readonly connectionString: string
  readonly stop: () => Promise<void>
}

export type CloudDevDatabaseLayout = Pick<DevelopmentLayout, "postgres"> & {
  readonly runtime: Pick<DevelopmentLayout["runtime"], "root">
}

const databasePorts = { base: 22_000, range: 8_000 }
const databaseName = "postgres"

export async function startCloudDevDatabase(options: {
  readonly instanceHash: string
  readonly layout: CloudDevDatabaseLayout
  readonly repoRoot: string
}): Promise<CloudDevDatabase | undefined> {
  let server: LocalPostgres
  try {
    server = await startServer(options)
  } catch (error) {
    console.error(
      `Cloud dev database unavailable (${messageOf(error)}); the dev cloud will not start.`
    )
    return undefined
  }
  const connectionString = server.url(databaseName)
  await migrate(options.repoRoot, connectionString).catch((error: unknown) => {
    console.error(`Cloud dev database migrations failed (${messageOf(error)})`)
  })
  console.log(`Cloud dev database is listening on 127.0.0.1:${server.port}`)
  return { connectionString, stop: server.stop }
}

async function startServer(options: {
  readonly instanceHash: string
  readonly layout: CloudDevDatabaseLayout
  readonly repoRoot: string
}): Promise<LocalPostgres> {
  return startLocalPostgres({
    binaries: await ensurePostgresBinaries(options.repoRoot),
    dataDirectory: options.layout.postgres,
    port: await databasePort(options.instanceHash),
    durability: "durable",
    logFile: join(options.layout.runtime.root, "postgres.log")
  })
}

function databasePort(instanceHash: string): Promise<number> {
  const preferred =
    databasePorts.base + (Number.parseInt(instanceHash.slice(0, 8), 16) % databasePorts.range)
  return findAvailablePort(preferred, databasePorts.base, databasePorts.range)
}

function migrate(repoRoot: string, connectionString: string): Promise<void> {
  return runCommand("bun", ["run", "--cwd", "apps/cloud", "db:migrate"], {
    cwd: repoRoot,
    env: { ...process.env, CLOUD_DATABASE_URL: connectionString }
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
