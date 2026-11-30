import type { CopiedColumn, CopiedTable, Row } from "./tables.ts"

const usageColumns = new Set([
  "apikey.last_request",
  "apikey.request_count",
  "apikey.updated_at",
  "session.expires_at",
  "session.updated_at",
  "device_code.last_polled_at"
])

export const toPostgres = (column: CopiedColumn, value: unknown): unknown => {
  if (value === null || value === undefined) return null
  if (column.type === "PgTimestamp") return new Date(epochMilliseconds(column, value))
  if (column.type === "PgBoolean") return sqliteBoolean(column, value)
  if (column.type === "PgText") return expectType(column, value, "string")
  if (column.type === "PgInteger" || column.type === "PgBigInt53")
    return expectType(column, value, "number")
  throw new Error(`No D1 conversion for ${column.name} (${column.type})`)
}

export const toSnapshotValue = (column: CopiedColumn, value: unknown): unknown => {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.getTime()
  if (column.type === "PgBoolean") return value === true || value === 1 ? 1 : 0
  if (column.type === "PgBigInt53") return Number(value)
  return value
}

export const normalizedRow = (table: CopiedTable, row: Row): string =>
  JSON.stringify(table.columns.map((column) => toSnapshotValue(column, row[column.name])))

export const durableContent = (table: CopiedTable, row: Row): string =>
  JSON.stringify(
    table.columns
      .filter((column) => !usageColumns.has(`${table.name}.${column.name}`))
      .map((column) => toSnapshotValue(column, row[column.name]))
  )

export const rowKey = (table: CopiedTable, row: Row): string =>
  JSON.stringify(table.key.map((name) => row[name]))

const epochMilliseconds = (column: CopiedColumn, value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value
  throw new Error(`${column.name} holds ${JSON.stringify(value)}, not epoch milliseconds`)
}

const sqliteBoolean = (column: CopiedColumn, value: unknown): boolean => {
  if (value === 0 || value === 1) return value === 1
  throw new Error(`${column.name} holds ${JSON.stringify(value)}, not a SQLite boolean`)
}

const expectType = (column: CopiedColumn, value: unknown, type: "number" | "string"): unknown => {
  if (typeof value === type) return value
  throw new Error(`${column.name} holds ${JSON.stringify(value)}, not a ${type}`)
}
