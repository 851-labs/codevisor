import { projectChatEvent as project } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import { revisionRows } from "./common-rows.js"
import type { SessionEventRow } from "./rows.js"
import { sqliteChatRows } from "./sqlite-chat-rows.js"

export const projectChatEvent = (
  sqlite: Database.Database,
  event: SessionEventRow
): string | undefined => Effect.runSync(project(sqliteChatRows(sqlite, event.session_id), event))

export const insertSessionEvent = (
  sqlite: Database.Database,
  row: Omit<SessionEventRow, "revision" | "chat_item_id"> & {
    readonly chat_item_id?: string | null
  }
): SessionEventRow => {
  const revision = nextSessionRevision(sqlite, row.session_id)
  const event: SessionEventRow = {
    ...row,
    revision,
    chat_item_id: row.chat_item_id ?? null
  }
  sqlite
    .prepare(sessionEventSql.insert)
    .run(
      event.session_id,
      event.revision,
      event.global_event_id,
      event.server_id,
      event.kind,
      event.created_at,
      event.payload,
      event.chat_item_id
    )
  return event
}

const nextSessionRevision = (sqlite: Database.Database, sessionId: string): number =>
  revisionRows.one(sqlite.prepare(bumpSessionRevisionSql).get(sessionId)).revision

const bumpSessionRevisionSql =
  "update sessions set revision = revision + 1 where id = ? returning revision"

const sessionEventSql = {
  insert: `insert into session_events (
        session_id, revision, global_event_id, server_id, kind, created_at, payload, chat_item_id
      ) values (?, ?, ?, ?, ?, ?, ?, ?)`
}
