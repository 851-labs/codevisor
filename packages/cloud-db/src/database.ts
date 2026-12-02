import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from "drizzle-orm/node-postgres"
import type { PgDatabase } from "drizzle-orm/pg-core"
import { Pool } from "pg"

import { postgresClientConfig } from "./postgres-connection.js"
import * as schema from "./schema.js"

export type CloudDatabase = NodePgDatabase<typeof schema>

export type CloudQueries = PgDatabase<NodePgQueryResultHKT, typeof schema>

export interface DatabaseConnection {
  readonly db: CloudDatabase
  readonly close: () => Promise<void>
}

export interface PoolOptions {
  readonly max: number
  readonly idleTimeoutMs?: number
  readonly connectionTimeoutMs?: number
}

const connectionsPerRequest = 4
const settlePollMs = 1
const defaultIdleTimeoutMs = 60_000
const defaultConnectionTimeoutMs = 10_000

export const connectPool = (connectionString: string, options: PoolOptions): DatabaseConnection => {
  const pool = new Pool({
    ...postgresClientConfig(connectionString),
    max: options.max,
    idleTimeoutMillis: options.idleTimeoutMs ?? defaultIdleTimeoutMs,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? defaultConnectionTimeoutMs,
    keepAlive: true
  })
  return pooledConnection(pool)
}

export const connectDatabase = (connectionString: string): DatabaseConnection =>
  pooledConnection(
    new Pool({ ...postgresClientConfig(connectionString), max: connectionsPerRequest })
  )

const pooledConnection = (pool: Pool): DatabaseConnection => {
  let closing = false
  pool.on("error", (cause) => {
    if (!closing) console.error("database connection failed", cause)
  })
  return {
    db: drizzle({ client: pool, schema }),
    close: async () => {
      await settledQueries(pool)
      closing = true
      await pool.end()
    }
  }
}

const settledQueries = async (pool: Pool): Promise<void> => {
  while (pool.waitingCount > 0 || pool.totalCount > pool.idleCount)
    await new Promise((resolve) => setTimeout(resolve, settlePollMs))
}
