import { jsonRecord, type JsonRecord } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { integer, nullable, rowReader, text } from "./row-reader.js"
import type { SessionEventRow } from "./rows.js"
import type { ServiceContext } from "./service-context.js"

export type SessionAnnouncement =
  | { readonly id: number; readonly type: "errored"; readonly message: string }
  | { readonly id: number; readonly type: "waiting_for_user"; readonly kind: string }
  | { readonly id: number; readonly type: "user_message"; readonly text: string }

export interface SessionAnnouncementsService {
  readonly listSessionAnnouncements: (
    sessionId: string
  ) => Effect.Effect<ReadonlyArray<SessionAnnouncement>, DatabaseError>
  readonly listAnnouncingSessions: Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly forgetSessionAnnouncement: (id: number) => Effect.Effect<void, DatabaseError>
  readonly noteSessionWake: (
    subscriberId: string,
    sourceId: string
  ) => Effect.Effect<void, DatabaseError>
  readonly sessionWokenBy: (sessionId: string) => Effect.Effect<ReadonlySet<string>, DatabaseError>
  readonly forgetSessionWakes: (sessionId: string) => Effect.Effect<void, DatabaseError>
}

export const projectSessionAnnouncements = (
  sqlite: Database.Database,
  event: SessionEventRow
): void => {
  const payload = jsonRecord(JSON.parse(event.payload))
  if (payload === undefined) return
  const sessionId = event.session_id
  const announce = (type: SessionAnnouncement["type"], detail: JsonRecord) =>
    sqlite
      .prepare(announcementSql.insert)
      .run(sessionId, type, JSON.stringify(detail), event.created_at)

  if (event.kind === "session.error") {
    announce("errored", { message: String(payload.message) })
    return
  }
  if (event.kind === "session.attention.updated") {
    const kind = typeof payload.actionRequiredKind === "string" ? payload.actionRequiredKind : null
    const previous = actionRows.maybe(sqlite.prepare(announcementSql.action).get(sessionId))
    sqlite.prepare(announcementSql.recordAction).run(sessionId, kind)
    if (kind !== null && kind !== previous?.action_kind) announce("waiting_for_user", { kind })
    return
  }
  if (event.kind !== "session.output" || payload.role !== "user") return
  if (payload.origin !== "event") sqlite.prepare(announcementSql.forgetWakes).run(sessionId)
  if (payload.origin === undefined && payload.sentByAgentId === undefined) {
    announce("user_message", { text: typeof payload.text === "string" ? payload.text : "" })
  }
}

export const makeSessionAnnouncementsService = ({
  sqlite
}: ServiceContext): SessionAnnouncementsService => ({
  listSessionAnnouncements: (rawSessionId) =>
    attempt("listSessionAnnouncements", () =>
      announcementRows
        .all(sqlite.prepare(announcementSql.pending).all(canonicalUuid(rawSessionId)))
        .flatMap(announcementFromRow)
    ),
  listAnnouncingSessions: Effect.suspend(() =>
    attempt("listAnnouncingSessions", () =>
      sessionRows.all(sqlite.prepare(announcementSql.sessions).all()).map((row) => row.session_id)
    )
  ),
  forgetSessionAnnouncement: (id) =>
    attempt("forgetSessionAnnouncement", () => {
      sqlite.prepare(announcementSql.forget).run(id)
    }),
  noteSessionWake: (subscriberId, sourceId) =>
    attempt("noteSessionWake", () => {
      sqlite.prepare(announcementSql.noteWake).run(canonicalUuid(subscriberId), sourceId)
    }),
  sessionWokenBy: (rawSessionId) =>
    attempt(
      "sessionWokenBy",
      () =>
        new Set(
          wakeRows
            .all(sqlite.prepare(announcementSql.wokenBy).all(canonicalUuid(rawSessionId)))
            .map((row) => row.source_id)
        )
    ),
  forgetSessionWakes: (rawSessionId) =>
    attempt("forgetSessionWakes", () => {
      sqlite.prepare(announcementSql.forgetWakes).run(canonicalUuid(rawSessionId))
    })
})

const announcementRows = rowReader({ id: integer, type: text, detail: text })

const actionRows = rowReader({ action_kind: nullable(text) })

const sessionRows = rowReader({ session_id: text })

const wakeRows = rowReader({ source_id: text })

const announcementFromRow = (row: {
  readonly id: number
  readonly type: string
  readonly detail: string
}): ReadonlyArray<SessionAnnouncement> => {
  const detail = jsonRecord(JSON.parse(row.detail)) ?? {}
  const value = (key: string) => (typeof detail[key] === "string" ? detail[key] : "")
  if (row.type === "errored") return [{ id: row.id, type: "errored", message: value("message") }]
  if (row.type === "waiting_for_user") {
    return [{ id: row.id, type: "waiting_for_user", kind: value("kind") }]
  }
  if (row.type === "user_message") {
    return [{ id: row.id, type: "user_message", text: value("text") }]
  }
  return []
}

const announcementSql = {
  insert: `insert into session_announcements (session_id, type, detail, created_at)
    values (?, ?, ?, ?)`,
  pending: "select id, type, detail from session_announcements where session_id = ? order by id",
  sessions: "select distinct session_id from session_announcements order by session_id",
  forget: "delete from session_announcements where id = ?",
  action: "select action_kind from session_announced_actions where session_id = ?",
  recordAction: `insert into session_announced_actions (session_id, action_kind) values (?, ?)
    on conflict(session_id) do update set action_kind = excluded.action_kind`,
  noteWake: `insert into session_event_wakes (subscriber_id, source_id) values (?, ?)
    on conflict do nothing`,
  wokenBy: "select source_id from session_event_wakes where subscriber_id = ?",
  forgetWakes: "delete from session_event_wakes where subscriber_id = ?"
}
