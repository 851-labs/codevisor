import { readFile } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"

import { postgresClientConfig } from "@codevisor/cloud-db"
import { migrateDatabase } from "@codevisor/cloud-db/migrate"
import { Client } from "pg"

import { copySnapshot, isIdentical, verifyCopy, type TableReport } from "./d1-copy/copy.ts"
import { applyReconcile, hasConflicts, planReconcile, type TablePlan } from "./d1-copy/reconcile.ts"
import type { Row, Snapshot } from "./d1-copy/tables.ts"

const usage = `Usage (target: CLOUD_DATABASE_URL, a direct connection to the database):
  node scripts/copy-d1-to-postgres.ts copy <d1-export.sql>
  node scripts/copy-d1-to-postgres.ts verify <d1-export.sql>
  node scripts/copy-d1-to-postgres.ts reconcile <first-export.sql> <final-export.sql> [--apply]`

const sqliteTablesSql =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"

const main = async (args: ReadonlyArray<string>): Promise<boolean> => {
  const [command, ...rest] = args
  const connectionString = process.env.CLOUD_DATABASE_URL
  if (connectionString === undefined || connectionString === "") throw new Error(usage)

  if (command === "copy" && rest[0] !== undefined) return copy(connectionString, rest[0])
  if (command === "verify" && rest[0] !== undefined) return verify(connectionString, rest[0])
  if (command === "reconcile" && rest[0] !== undefined && rest[1] !== undefined)
    return reconcile(connectionString, rest[0], rest[1], rest.includes("--apply"))
  throw new Error(usage)
}

const copy = async (connectionString: string, exportPath: string): Promise<boolean> => {
  const snapshot = await readExport(exportPath)
  await migrateDatabase(connectionString)
  return withClient(connectionString, async (client) => {
    await copySnapshot(client, snapshot)
    return printReports(await verifyCopy(client, snapshot))
  })
}

const verify = async (connectionString: string, exportPath: string): Promise<boolean> => {
  const snapshot = await readExport(exportPath)
  return withClient(connectionString, async (client) =>
    printReports(await verifyCopy(client, snapshot))
  )
}

const reconcile = async (
  connectionString: string,
  basePath: string,
  finalPath: string,
  apply: boolean
): Promise<boolean> => {
  const [base, final] = await Promise.all([readExport(basePath), readExport(finalPath)])
  return withClient(connectionString, async (client) => {
    const plans = await planReconcile(client, base, final)
    printPlans(plans)
    if (hasConflicts(plans)) return false
    if (apply) await applyReconcile(client, plans)
    else console.log("Dry run: pass --apply to write these changes.")
    return true
  })
}

const readExport = async (path: string): Promise<Snapshot> => {
  const sqlite = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false })
  sqlite.exec(await readFile(path, "utf8"))
  const names = sqlite
    .prepare(sqliteTablesSql)
    .all()
    .map((row) => String(row.name))
  const snapshot = new Map(names.map((name) => [name, tableRows(sqlite, name)]))
  sqlite.close()
  return snapshot
}

const tableRows = (sqlite: DatabaseSync, name: string): Array<Row> =>
  sqlite.prepare(selectTableSql(name)).all()

const selectTableSql = (name: string): string => `SELECT * FROM "${name.replaceAll('"', '""')}"`

const withClient = async <T>(
  connectionString: string,
  work: (client: Client) => Promise<T>
): Promise<T> => {
  const client = new Client(postgresClientConfig(connectionString))
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

const printReports = (reports: ReadonlyArray<TableReport>): boolean => {
  console.table(reports.map((report) => ({ ...report, identical: isIdentical(report) })))
  return reports.every(isIdentical)
}

const printPlans = (plans: ReadonlyArray<TablePlan>): void => {
  console.table(
    plans.map((plan) => ({
      table: plan.table.name,
      inserts: plan.inserts.length,
      updates: plan.updates.length,
      deletes: plan.deletes.length,
      conflicts: plan.conflicts.length
    }))
  )
  for (const plan of plans)
    for (const key of plan.conflicts) console.error(`Conflict in ${plan.table.name}: ${key}`)
}

try {
  process.exitCode = (await main(process.argv.slice(2))) ? 0 : 1
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
