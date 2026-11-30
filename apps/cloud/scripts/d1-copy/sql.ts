import type { CopiedTable } from "./tables.ts"

export interface Queryable {
  query(
    text: string,
    values?: Array<unknown>
  ): Promise<{ readonly rows: Array<Record<string, unknown>> }>
}

export const beginSql = "BEGIN"
export const commitSql = "COMMIT"
export const rollbackSql = "ROLLBACK"

export const quoted = (identifier: string): string => `"${identifier.replaceAll('"', '""')}"`

export const selectAllSql = (table: CopiedTable): string => `SELECT * FROM ${quoted(table.name)}`

export const anyRowSql = (table: CopiedTable): string =>
  `SELECT 1 AS present FROM ${quoted(table.name)} LIMIT 1`

export const insertRowsSql = (
  table: CopiedTable,
  columns: ReadonlyArray<string>,
  rowCount: number
): string => {
  const tuples = Array.from({ length: rowCount }, (_, row) =>
    placeholders(columns.length, row * columns.length)
  )
  return `INSERT INTO ${quoted(table.name)} (${columns.map(quoted).join(", ")}) VALUES ${tuples.join(", ")}`
}

export const updateRowSql = (table: CopiedTable, columns: ReadonlyArray<string>): string => {
  const assignments = columns.map((column, index) => `${quoted(column)} = $${index + 1}`)
  return `UPDATE ${quoted(table.name)} SET ${assignments.join(", ")} WHERE ${keyMatch(table, columns.length)}`
}

export const deleteRowSql = (table: CopiedTable): string =>
  `DELETE FROM ${quoted(table.name)} WHERE ${keyMatch(table, 0)}`

export const inTransaction = async <T>(db: Queryable, work: () => Promise<T>): Promise<T> => {
  await db.query(beginSql)
  try {
    const result = await work()
    await db.query(commitSql)
    return result
  } catch (cause) {
    await db.query(rollbackSql)
    throw cause
  }
}

const placeholders = (count: number, offset: number): string =>
  `(${Array.from({ length: count }, (_, index) => `$${offset + index + 1}`).join(", ")})`

const keyMatch = (table: CopiedTable, offset: number): string =>
  table.key.map((column, index) => `${quoted(column)} = $${offset + index + 1}`).join(" AND ")
