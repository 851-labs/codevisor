import { readFileSync } from "node:fs"
import path from "node:path"

import { Client } from "pg"

import { postgresClientConfig } from "../src/postgres-connection.ts"

const tag = process.argv[2]
const connectionString = process.env.CLOUD_DATABASE_URL
if (tag === undefined || !/^\d{4}_[a-z0-9_]+$/.test(tag)) {
  console.error("Name the migration to undo, e.g. bun run db:undo 0003_hosted_mcp_oauth_server")
  process.exit(1)
}
if (connectionString === undefined || connectionString === "") {
  console.error("CLOUD_DATABASE_URL is not set; refusing to guess which database to change.")
  process.exit(1)
}

const LOCK_TIMEOUT_SQL = "SET lock_timeout = '5s'"
const BEGIN_SQL = "BEGIN"
const COMMIT_SQL = "COMMIT"
const ROLLBACK_SQL = "ROLLBACK"

const undoSql = readFileSync(
  path.join(import.meta.dirname, "..", "rollbacks", `${tag}.down.sql`),
  "utf8"
)
const client = new Client(postgresClientConfig(connectionString))
await client.connect()
try {
  await client.query(LOCK_TIMEOUT_SQL)
  await client.query(BEGIN_SQL)
  await client.query(undoSql)
  await client.query(COMMIT_SQL)
  console.log(`Undid ${tag}`)
} catch (cause) {
  await client.query(ROLLBACK_SQL)
  throw cause
} finally {
  await client.end()
}
