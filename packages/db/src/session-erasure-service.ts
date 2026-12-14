import { isoTimestamp } from "@codevisor/api"
import type Database from "better-sqlite3"
import type { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { rowReader, text } from "./row-reader.js"
import type { ServiceContext } from "./service-context.js"

export interface SessionErasureService {
  readonly beginSessionErasure: (sessionId: string) => Effect.Effect<void, DatabaseError>
  readonly listSessionErasures: Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly eraseSessionContentBatch: (sessionId: string) => Effect.Effect<boolean, DatabaseError>
}

export const rowsPerErasureBatch = 256
export const itemsPerErasureBatch = 32

export const makeSessionErasureService = ({ sqlite }: ServiceContext): SessionErasureService => ({
  beginSessionErasure: (sessionId) =>
    attempt("beginSessionErasure", () => {
      sqlite.prepare(erasureSql.begin).run(isoTimestamp(), canonicalUuid(sessionId))
    }),
  listSessionErasures: attempt("listSessionErasures", () =>
    erasureRows.all(sqlite.prepare(erasureSql.pending).all()).map((row) => row.session_id)
  ),
  eraseSessionContentBatch: (sessionId) =>
    attempt("eraseSessionContentBatch", () =>
      sqlite.transaction(() => erasedRows(eraserFor(sqlite), canonicalUuid(sessionId)) > 0)()
    )
})

interface Eraser {
  readonly oldestItemRows: ReadonlyArray<Database.Statement>
  readonly oldestItems: Database.Statement
  readonly sessionRows: ReadonlyArray<Database.Statement>
}

const eraserFor = (sqlite: Database.Database): Eraser => ({
  oldestItemRows: tablesKeyedByItem.map((table) => sqlite.prepare(eraseOldestItemRowsSql(table))),
  oldestItems: sqlite.prepare(erasureSql.oldestItems),
  sessionRows: tablesKeyedBySession.map((table) => sqlite.prepare(eraseSessionRowsSql(table)))
})

const erasedRows = (eraser: Eraser, sessionId: string): number => {
  const fromItems = erasedFromOldestItems(eraser, sessionId)
  if (fromItems > 0) return fromItems

  return erasedFrom(eraser.sessionRows, [sessionId])
}

const erasedFromOldestItems = (eraser: Eraser, sessionId: string): number => {
  const oldest = [sessionId, itemsPerErasureBatch]
  const rows = erasedFrom(eraser.oldestItemRows, oldest)
  if (rows >= rowsPerErasureBatch) return rows

  return rows + eraser.oldestItems.run(oldest).changes
}

const erasedFrom = (
  statements: ReadonlyArray<Database.Statement>,
  owner: ReadonlyArray<string | number>
): number => {
  let erased = 0
  for (const statement of statements) {
    if (erased >= rowsPerErasureBatch) return erased

    erased += statement.run(...owner, rowsPerErasureBatch - erased).changes
  }
  return erased
}

const oldestItemsSql = "select id from chat_items where session_id = ? order by position limit ?"

const erasureSql = {
  begin: `insert or ignore into session_erasures (session_id, requested_at)
    select id, ? from sessions where id = ?`,
  pending: "select session_id from session_erasures order by requested_at, session_id",
  oldestItems: `delete from chat_items where id in (${oldestItemsSql})`
}

const eraseOldestItemRowsSql = (table: string): string =>
  `delete from ${table} where rowid in (
    select ${table}.rowid from (${oldestItemsSql}) item
    cross join ${table} on ${table}.item_id = item.id
    limit ?
  )`

const eraseSessionRowsSql = (table: string): string =>
  `delete from ${table} where rowid in (select rowid from ${table} where session_id = ? limit ?)`

const tablesKeyedByItem = [
  "transcript_text_chunks",
  "transcript_body_chunks",
  "transcript_body_fields",
  "transcript_entries",
  "transcript_heads",
  "chat_parts",
  "chat_item_media",
  "chat_item_file_changes",
  "chat_item_routes"
]

const tablesKeyedBySession = ["session_files", "session_actions", "session_events"]

const erasureRows = rowReader({ session_id: text })
