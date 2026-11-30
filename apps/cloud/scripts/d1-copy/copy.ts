import { anyRowSql, inTransaction, insertRowsSql, selectAllSql, type Queryable } from "./sql.ts"
import {
  copiedTables,
  isRetiredTable,
  tableNamed,
  type CopiedTable,
  type Row,
  type Snapshot
} from "./tables.ts"
import { normalizedRow, rowKey, toPostgres } from "./values.ts"

export interface TableReport {
  readonly table: string
  readonly source: number
  readonly target: number
  readonly missing: number
  readonly unexpected: number
  readonly changed: number
}

const maxParameters = 60_000

export const copySnapshot = async (db: Queryable, snapshot: Snapshot): Promise<void> => {
  requireKnownTables(snapshot)
  await requireEmptyTarget(db)
  await inTransaction(db, async () => {
    for (const table of copiedTables) await insertRows(db, table, snapshot.get(table.name) ?? [])
  })
}

export const verifyCopy = async (
  db: Queryable,
  snapshot: Snapshot
): Promise<Array<TableReport>> => {
  const reports = []
  for (const table of copiedTables) {
    const target = (await db.query(selectAllSql(table))).rows
    reports.push(compareRows(table, snapshot.get(table.name) ?? [], target))
  }
  return reports
}

export const isIdentical = (report: TableReport): boolean =>
  report.missing === 0 && report.unexpected === 0 && report.changed === 0

export const insertRows = async (
  db: Queryable,
  table: CopiedTable,
  rows: ReadonlyArray<Row>
): Promise<void> => {
  const columns = sourceColumns(table, rows)
  const perStatement = Math.max(1, Math.floor(maxParameters / Math.max(1, columns.length)))
  for (let start = 0; start < rows.length; start += perStatement) {
    const batch = rows.slice(start, start + perStatement)
    await db.query(
      insertRowsSql(table, columns, batch.length),
      batch.flatMap((row) => values(table, columns, row))
    )
  }
}

export const values = (
  table: CopiedTable,
  columns: ReadonlyArray<string>,
  row: Row
): Array<unknown> => columns.map((name) => toPostgres(columnNamed(table, name), row[name]))

const requireKnownTables = (snapshot: Snapshot): void => {
  const unknown = [...snapshot.keys()].filter(
    (name) => !isRetiredTable(name) && tableNamed(name) === undefined
  )
  if (unknown.length > 0)
    throw new Error(`The D1 export has tables Postgres lacks: ${unknown.join(", ")}`)
}

const requireEmptyTarget = async (db: Queryable): Promise<void> => {
  for (const table of copiedTables) {
    if ((await db.query(anyRowSql(table))).rows.length > 0)
      throw new Error(`Refusing to copy into a database that already has ${table.name} rows`)
  }
}

const sourceColumns = (table: CopiedTable, rows: ReadonlyArray<Row>): Array<string> => {
  const present = new Set(rows.flatMap((row) => Object.keys(row)))
  const unknown = [...present].filter(
    (name) => !table.columns.some((column) => column.name === name)
  )
  if (unknown.length > 0)
    throw new Error(`${table.name} has columns Postgres lacks: ${unknown.join(", ")}`)

  return table.columns.map((column) => column.name).filter((name) => present.has(name))
}

const columnNamed = (table: CopiedTable, name: string) => {
  const column = table.columns.find((candidate) => candidate.name === name)
  if (column === undefined) throw new Error(`${table.name} has no column ${name}`)
  return column
}

const compareRows = (
  table: CopiedTable,
  source: ReadonlyArray<Row>,
  target: ReadonlyArray<Row>
): TableReport => {
  const sourceRows = new Map(source.map((row) => [rowKey(table, row), normalizedRow(table, row)]))
  const targetRows = new Map(target.map((row) => [rowKey(table, row), normalizedRow(table, row)]))
  const keys = new Set([...sourceRows.keys(), ...targetRows.keys()])
  const differing = [...keys].filter((key) => sourceRows.get(key) !== targetRows.get(key))
  return {
    table: table.name,
    source: source.length,
    target: target.length,
    missing: differing.filter((key) => !targetRows.has(key)).length,
    unexpected: differing.filter((key) => !sourceRows.has(key)).length,
    changed: differing.filter((key) => sourceRows.has(key) && targetRows.has(key)).length
  }
}
