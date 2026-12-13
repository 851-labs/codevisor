import {
  appendTranscriptText as append,
  readTranscriptText as read,
  textPrefix
} from "@codevisor/chat-store"
import { payloadMarkdown, payloadText, type JsonRecord } from "@codevisor/chat-store"
import { parseJsonObject } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import { integer, rowReader, text as textColumn } from "./row-reader.js"
import { sqliteChatRows } from "./sqlite-chat-rows.js"
import { transcriptTextResource } from "./transcript-bodies.js"

const patchHeadRows = rowReader({
  entry_key: textColumn,
  payload: textColumn,
  text_length: integer,
  position: integer
})

type PatchHeadRow = ReturnType<typeof patchHeadRows.one>

export { transcriptTextBlockSize } from "@codevisor/chat-store"
const prefix = textPrefix

export const appendTranscriptText = (
  db: Database.Database,
  itemId: string,
  key: string,
  text: string,
  replace = false
): void => Effect.runSync(append(sqliteChatRows(db, ""), itemId, key, text, replace))

export const readTranscriptText = (
  db: Database.Database,
  itemId: string,
  key: string,
  limit?: number
): string => Effect.runSync(read(sqliteChatRows(db, ""), itemId, key, limit))

const readTranscriptPatchHead = (
  db: Database.Database,
  itemId: string,
  parent: string,
  revision: number
) => {
  return patchHeadRows.maybe(db.prepare(patchHeadSql).get(itemId, parent, revision))
}

const makeTranscriptEventPatch = (
  db: Database.Database,
  itemId: string,
  revision: number,
  payload: JsonRecord,
  row: PatchHeadRow
): JsonRecord => {
  const metadata = parseJsonObject(row.payload)
  const final = payload.sessionUpdate === "assistant_message_finalized"
  const replaced = final || payload.sessionUpdate === "assistant_text_rewritten"
  const rawText = (replaced ? payloadMarkdown(payload) : payloadText(payload)) ?? ""
  const offset = replaced ? 0 : row.text_length - rawText.length
  const text = prefix(rawText, 24_000)
  return {
    ...metadata,
    sessionUpdate: "agent_message_patch",
    messageId: metadata.messageId ?? row.entry_key,
    text,
    offset,
    detailResource: transcriptTextResource(db, itemId, row.entry_key),
    totalLength: row.text_length,
    generation: metadata.generation ?? 0,
    stateRevision: revision,
    statePosition: row.position,
    isFinalized: final,
    chatItemId: itemId
  }
}

export const textPatchForEvent = (
  db: Database.Database,
  itemId: string,
  revision: number,
  payload: JsonRecord
): JsonRecord | undefined => {
  const row = patchedEntryRow(db, itemId, revision, payload)
  if (row === undefined) return undefined
  return makeTranscriptEventPatch(db, itemId, revision, payload, row)
}

const patchedEntryRow = (
  db: Database.Database,
  itemId: string,
  revision: number,
  payload: JsonRecord
): PatchHeadRow | undefined => {
  if (payload.sessionUpdate === "assistant_text_rewritten") {
    return patchHeadRows.maybe(
      db.prepare(rewrittenEntrySql).get(itemId, payload.entryKey, revision)
    )
  }
  if (!isStreamedText(payload)) return undefined

  const parent = typeof payload.parentToolCallId === "string" ? payload.parentToolCallId : ""
  return readTranscriptPatchHead(db, itemId, parent, revision)
}

const isStreamedText = (payload: JsonRecord): boolean =>
  payload.sessionUpdate === "agent_message_chunk" ||
  payload.sessionUpdate === "assistant_message_finalized" ||
  payload.role === "assistant"

const rewrittenEntrySql = `select entry_key, payload, text_length, position from transcript_entries
    where item_id = ? and entry_key = ? and revision = ?`

const patchHeadSql = `select e.entry_key, e.payload, e.text_length, e.position from transcript_heads h
    join transcript_entries e on e.item_id = h.item_id and e.entry_key = h.entry_key
    where h.item_id = ? and h.parent_id = ? and e.revision = ?`
