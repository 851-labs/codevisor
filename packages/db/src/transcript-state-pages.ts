import type { TranscriptItemDetails } from "@codevisor/api"
import type { JsonRecord } from "@codevisor/chat-store"
import { parseJsonObject } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Schema } from "effect"

import { payloadRows } from "./common-rows.js"
import { integer, rowReader, text as textColumn } from "./row-reader.js"
import {
  transcriptBodyResource,
  transcriptTextResource,
  readToolSnapshot,
  inlineTranscriptFields
} from "./transcript-bodies.js"
import { readTranscriptText } from "./transcript-state.js"

const maxPageBytes = 96 * 1024
const Cursor = Schema.Struct({
  position: Schema.Number,
  key: Schema.String,
  reverse: Schema.optional(Schema.Boolean)
})
type Cursor = typeof Cursor.Type

const isCursor = Schema.is(Cursor)

const itemCursorRows = rowReader({ revision: integer, cursor: integer })

const entryRows = rowReader({
  entry_key: textColumn,
  position: integer,
  revision: integer,
  category: textColumn,
  text_length: integer,
  bytes: integer
})

type EntryRow = ReturnType<typeof entryRows.one>

const decodePageCursor = (after: string): Cursor => {
  const cursor: unknown = JSON.parse(Buffer.from(after, "base64url").toString())
  if (!isCursor(cursor) || !Number.isSafeInteger(cursor.position)) {
    throw new Error("Invalid transcript state cursor")
  }
  return cursor
}

const encodePageCursor = (entry: { position: number; key: string }, reverse = false): string =>
  Buffer.from(JSON.stringify({ position: entry.position, key: entry.key, reverse })).toString(
    "base64url"
  )

export const readTranscriptStatePage = (
  db: Database.Database,
  sessionId: string,
  itemId: string,
  after?: string
): TranscriptItemDetails | undefined =>
  db.transaction(() => {
    const item = itemRevisions(db, sessionId, itemId)
    if (item === undefined) return undefined
    const cursor = pageCursor(after)
    const entries: Array<{
      key: string
      position: number
      revision: number
      payload: JsonRecord
    }> = []
    let bytes = 0
    const reverse = cursor.reverse === true
    const rows = entriesPastCursor(db, itemId, cursor, reverse)
    for (const row of rows) {
      if (entries.length >= 32 || bytes >= maxPageBytes) {
        break
      }
      let payload = inlineTranscriptFields(parseJsonObject(entryPayload(db, itemId, row.entry_key)))
      const resource = transcriptBodyResource(db, itemId, row.entry_key)
      if (resource !== undefined) payload.detailResource = resource
      if (row.category === "tool") {
        payload.isSnapshot = true
        payload.stateRevision = row.revision
        payload.statePosition = row.position
      }
      if (row.category === "question") payload.statePosition = row.position
      if (row.category === "text" || row.category === "plan") {
        const text = readTranscriptText(db, itemId, row.entry_key, 24_000)
        const textResource = transcriptTextResource(db, itemId, row.entry_key)
        payload =
          row.category === "text"
            ? {
                ...payload,
                sessionUpdate: "agent_message_patch",
                messageId: payload.messageId ?? row.entry_key,
                text,
                offset: 0,
                totalLength: row.text_length,
                generation: payload.generation ?? 0,
                stateRevision: row.revision,
                statePosition: row.position,
                chatItemId: itemId,
                detailResource: textResource
              }
            : {
                ...payload,
                markdown: text,
                stateRevision: row.revision,
                ...(row.text_length > text.length ? { detailResource: textResource } : {})
              }
      }
      const size = Buffer.byteLength(JSON.stringify(payload))
      if (bytes + size > maxPageBytes && entries.length > 0) {
        break
      }
      entries.push({ key: row.entry_key, position: row.position, revision: row.revision, payload })
      bytes += size
    }
    if (reverse) entries.reverse()
    const first = entries[0]
    const end = entries.at(-1)
    const hasPrevious = first !== undefined && hasEntryBefore(db, itemId, first)
    const hasNext = end !== undefined && hasEntryAfter(db, itemId, end)
    const included = new Set(entries.map((entry) => entry.key))
    const parents = new Set(
      entries
        .map((entry) => entry.payload.parentToolCallId)
        .filter((id): id is string => typeof id === "string")
    )
    const context = [...parents].flatMap((parent) => {
      const key = `tool:${parent}`
      if (included.has(key)) return []
      const payload = readToolSnapshot(db, itemId, parent)
      if (payload === undefined) return []
      const header = Object.fromEntries(
        [
          "sessionUpdate",
          "toolCallId",
          "title",
          "kind",
          "status",
          "parentToolCallId",
          "isSnapshot",
          "stateRevision",
          "statePosition",
          "detailResource"
        ]
          .filter((field) => payload[field] !== undefined)
          .map((field) => [
            field,
            field === "title" ? String(payload[field]).slice(0, 512) : payload[field]
          ])
      )
      return [
        {
          key,
          position: Number(payload.statePosition),
          revision: Number(payload.stateRevision),
          payload: header
        }
      ]
    })
    return {
      itemId,
      revision: item.revision,
      eventCursor: item.cursor,
      entries: [...context, ...entries],
      ...(hasPrevious ? { previousBefore: encodePageCursor(first, true) } : {}),
      ...(hasNext ? { nextAfter: encodePageCursor(end) } : {})
    }
  })()

const pageCursor = (after: string | undefined): Cursor => {
  if (after === "latest") return { position: Number.MAX_SAFE_INTEGER, key: "", reverse: true }
  if (after === undefined) return { position: -1, key: "" }
  return decodePageCursor(after)
}

const itemRevisions = (db: Database.Database, sessionId: string, itemId: string) =>
  itemCursorRows.maybe(db.prepare(statePageSql.itemRevisions).get(itemId, sessionId))

const entriesPastCursor = (
  db: Database.Database,
  itemId: string,
  cursor: Cursor,
  reverse: boolean
): ReadonlyArray<EntryRow> =>
  entryRows.all(db.prepare(entryPageSql(reverse)).all(itemId, cursor.position, cursor.key))

const entryPayload = (db: Database.Database, itemId: string, entryKey: string): string =>
  payloadRows.one(db.prepare(statePageSql.entryPayload).get(itemId, entryKey)).payload

const hasEntryBefore = (db: Database.Database, itemId: string, entry: EntryPosition): boolean =>
  db.prepare(statePageSql.entryBefore).get(itemId, entry.position, entry.key) !== undefined

const hasEntryAfter = (db: Database.Database, itemId: string, entry: EntryPosition): boolean =>
  db.prepare(statePageSql.entryAfter).get(itemId, entry.position, entry.key) !== undefined

interface EntryPosition {
  readonly position: number
  readonly key: string
}

const entryPageSql = (reverse: boolean): string =>
  `select entry_key, position, revision, category, text_length, length(cast(payload as blob)) as bytes
    from transcript_entries where item_id = ? and (position, entry_key) ${reverse ? "<" : ">"} (?, ?)
    order by position ${reverse ? "desc" : "asc"}, entry_key ${reverse ? "desc" : "asc"} limit 33`

const statePageSql = {
  itemRevisions: `select chat_items.revision, sessions.revision as cursor from chat_items
    join sessions on sessions.id = chat_items.session_id where chat_items.id = ? and session_id = ?`,
  entryPayload: "select payload from transcript_entries where item_id = ? and entry_key = ?",
  entryBefore: `select 1 from transcript_entries where item_id = ?
    and (position, entry_key) < (?, ?) limit 1`,
  entryAfter: `select 1 from transcript_entries where item_id = ?
    and (position, entry_key) > (?, ?) limit 1`
}
