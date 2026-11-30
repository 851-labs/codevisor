import path from "node:path"

import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import { Client } from "pg"

import { postgresClientConfig } from "./postgres-connection.ts"

export const migrationsFolder = path.join(import.meta.dirname, "..", "drizzle")

const lockTimeoutSql = "SET lock_timeout = '5s'"
const statementTimeoutSql = "SET statement_timeout = '120s'"

export const migrateDatabase = async (connectionString: string): Promise<void> => {
  const client = new Client(postgresClientConfig(connectionString))
  await client.connect()
  try {
    await client.query(lockTimeoutSql)
    await client.query(statementTimeoutSql)
    await migrate(drizzle({ client }), { migrationsFolder })
  } finally {
    await client.end()
  }
}
