import { sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"

export const oneOf = (
  columns: ReadonlyArray<PgColumn>,
  tuples: ReadonlyArray<ReadonlyArray<string | number>>
) => sql`${tupleOf(columns)} in ${tupleOf(tuples.map(valuesOf))}`

const valuesOf = (tuple: ReadonlyArray<string | number>) =>
  tupleOf(tuple.map((value) => sql`${value}`))

const tupleOf = (parts: ReadonlyArray<PgColumn | ReturnType<typeof sql>>) =>
  sql`(${sql.join([...parts], sql`, `)})`
