import { insertRows, values } from "./copy.ts"
import { deleteRowSql, inTransaction, selectAllSql, updateRowSql, type Queryable } from "./sql.ts"
import { copiedTables, type CopiedTable, type Row, type Snapshot } from "./tables.ts"
import { durableContent, rowKey } from "./values.ts"

export interface TablePlan {
  readonly table: CopiedTable
  readonly inserts: ReadonlyArray<Row>
  readonly updates: ReadonlyArray<Row>
  readonly deletes: ReadonlyArray<Row>
  readonly conflicts: ReadonlyArray<string>
}

type Rows = ReadonlyMap<string, Row>

export const planReconcile = async (
  db: Queryable,
  base: Snapshot,
  final: Snapshot
): Promise<Array<TablePlan>> => {
  const plans = []
  for (const table of copiedTables) {
    const current = (await db.query(selectAllSql(table))).rows
    plans.push(
      planTable(
        table,
        keyed(table, base.get(table.name) ?? []),
        keyed(table, final.get(table.name) ?? []),
        keyed(table, current)
      )
    )
  }
  return plans
}

export const hasConflicts = (plans: ReadonlyArray<TablePlan>): boolean =>
  plans.some((plan) => plan.conflicts.length > 0)

export const applyReconcile = (db: Queryable, plans: ReadonlyArray<TablePlan>): Promise<void> =>
  inTransaction(db, async () => {
    for (const plan of plans.toReversed()) await deleteRows(db, plan)
    for (const plan of plans) {
      await insertRows(db, plan.table, plan.inserts)
      await updateRows(db, plan)
    }
  })

const planTable = (table: CopiedTable, base: Rows, final: Rows, current: Rows): TablePlan => {
  const inserts: Array<Row> = []
  const updates: Array<Row> = []
  const deletes: Array<Row> = []
  const conflicts: Array<string> = []
  for (const key of new Set([...base.keys(), ...final.keys()])) {
    const change = changeOf(table, base.get(key), final.get(key), current.get(key))
    if (change === "conflict") conflicts.push(key)
    else if (change === "insert") inserts.push(final.get(key)!)
    else if (change === "update") updates.push(final.get(key)!)
    else if (change === "delete") deletes.push(base.get(key)!)
  }
  return { table, inserts, updates, deletes, conflicts }
}

type Change = "none" | "insert" | "update" | "delete" | "conflict"

const changeOf = (
  table: CopiedTable,
  base: Row | undefined,
  final: Row | undefined,
  current: Row | undefined
): Change => {
  const same = (a: Row | undefined, b: Row | undefined): boolean =>
    a === undefined
      ? b === undefined
      : b !== undefined && durableContent(table, a) === durableContent(table, b)
  if (same(base, final) || same(final, current)) return "none"
  if (!same(base, current)) return "conflict"
  if (base === undefined) return "insert"
  return final === undefined ? "delete" : "update"
}

const deleteRows = async (db: Queryable, plan: TablePlan): Promise<void> => {
  for (const row of plan.deletes)
    await db.query(
      deleteRowSql(plan.table),
      plan.table.key.map((name) => row[name])
    )
}

const updateRows = async (db: Queryable, plan: TablePlan): Promise<void> => {
  const columns = plan.table.columns.map((column) => column.name)
  for (const row of plan.updates) {
    const keyValues = plan.table.key.map((name) => row[name])
    await db.query(updateRowSql(plan.table, columns), [
      ...values(plan.table, columns, row),
      ...keyValues
    ])
  }
}

const keyed = (table: CopiedTable, rows: ReadonlyArray<Row>): Rows =>
  new Map(rows.map((row) => [rowKey(table, row), row]))
