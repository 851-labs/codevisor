import type { TranscriptItemDetails } from "@codevisor/api"
import {
  detailPage,
  detailPageLimit,
  detailPreviewLimit,
  detailWindow,
  renderDetailEntry,
  transcriptDetailCursor,
  type DetailCursor
} from "@codevisor/chat-store"
import type Database from "better-sqlite3"

import { integer, rowReader, text } from "./row-reader.js"
import { transcriptBodyResource, transcriptTextResource } from "./transcript-bodies.js"
import { readTranscriptText } from "./transcript-state.js"

export const readTranscriptStatePage = (
  db: Database.Database,
  sessionId: string,
  itemId: string,
  after?: string
): TranscriptItemDetails | undefined =>
  db.transaction(() => {
    const item = itemCursorRows.maybe(db.prepare(itemSql).get(itemId, sessionId))
    if (item === undefined) return undefined
    const cursor = transcriptDetailCursor(after)
    if (!cursor) throw new Error("Invalid transcript state cursor")

    const window = detailWindow(entriesPastCursor(db, itemId, cursor), cursor)
    const parents = window.parentKeys.flatMap((key) => {
      const row = entryRows.maybe(db.prepare(parentSql).get(itemId, key))
      if (!row) return []
      return [renderDetailEntry(itemId, row, content(db, itemId, row))]
    })
    const opposite = window.opposite && hasEntryBeyond(db, itemId, window.opposite)
    return {
      itemId,
      revision: item.revision,
      eventCursor: item.cursor,
      ...detailPage(window, parents, opposite ?? false)
    }
  })()

const content = (db: Database.Database, itemId: string, row: EntryRow) => {
  const resource = transcriptBodyResource(db, itemId, row.key)
  if (row.category !== "text" && row.category !== "plan") return { resource }
  return {
    resource,
    text: readTranscriptText(db, itemId, row.key, detailPreviewLimit),
    textResource: transcriptTextResource(db, itemId, row.key)
  }
}

function* entriesPastCursor(db: Database.Database, itemId: string, cursor: DetailCursor) {
  const query = db.prepare(entryPageSql(cursor.reverse === true))
  for (const value of query.iterate(itemId, cursor.position, cursor.key)) {
    const row = entryRows.one(value)
    yield renderDetailEntry(itemId, row, content(db, itemId, row))
  }
}

const hasEntryBeyond = (db: Database.Database, itemId: string, cursor: DetailCursor) =>
  db.prepare(beyondSql(cursor.reverse === true)).get(itemId, cursor.position, cursor.key) !==
  undefined

const itemCursorRows = rowReader({ revision: integer, cursor: integer })
const entryRows = rowReader({
  key: text,
  position: integer,
  revision: integer,
  category: text,
  textLength: integer,
  payload: text
})
type EntryRow = ReturnType<typeof entryRows.one>

const itemSql = `select chat_items.revision, sessions.revision as cursor from chat_items
    join sessions on sessions.id = chat_items.session_id where chat_items.id = ? and session_id = ?`
const entrySql = `select entry_key as key, position, revision, category, text_length as textLength, payload
    from transcript_entries where item_id = ?`
const parentSql = `${entrySql} and entry_key = ?`
const beyondSql = (reverse: boolean) =>
  `select 1 from transcript_entries where item_id = ? and (position, entry_key) ${reverse ? "<" : ">"} (?, ?) limit 1`
const entryPageSql = (reverse: boolean) =>
  `${entrySql} and (position, entry_key) ${reverse ? "<" : ">"} (?, ?)
    order by position ${reverse ? "desc" : "asc"}, entry_key ${reverse ? "desc" : "asc"} limit ${detailPageLimit + 1}`
