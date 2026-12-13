import { jsonRecord, type JsonRecord } from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { nullable, rowReader, text } from "./row-reader.js"
import type { SessionEventRow } from "./rows.js"
import type { ServiceContext } from "./service-context.js"

export interface DeliveredAppContext {
  readonly viewId: string
  readonly revision: number
}

export interface SessionTurnsService {
  readonly hasLiveTurn: (sessionId: string) => Effect.Effect<boolean, DatabaseError>
  readonly listLiveTurnSessions: Effect.Effect<ReadonlyArray<string>, DatabaseError>
  readonly forgetEarlierServerTurns: Effect.Effect<void, DatabaseError>
  readonly recordPromptAppContexts: (
    sessionId: string,
    queueItemId: string,
    delivered: ReadonlyArray<DeliveredAppContext>
  ) => Effect.Effect<void, DatabaseError>
  readonly forgetSessionTurn: (sessionId: string) => Effect.Effect<void, DatabaseError>
  readonly completeEndedPrompt: (
    sessionId: string,
    queueItemId: string
  ) => Effect.Effect<boolean, DatabaseError>
  readonly finishPromptQueueItem: (
    sessionId: string,
    queueItemId: string,
    options: { readonly delivered: boolean }
  ) => Effect.Effect<boolean, DatabaseError>
}

export const endsTurn = (event: Pick<SessionEventRow, "kind">, payload: JsonRecord): boolean =>
  event.kind === "session.error" ||
  (event.kind === "session.updated" &&
    (payload.turnState === "ended" || typeof payload.stopReason === "string"))

export const projectSessionTurn = (sqlite: Database.Database, event: SessionEventRow): void => {
  const payload = jsonRecord(JSON.parse(event.payload))
  if (payload === undefined) return
  const sessionId = event.session_id
  if (event.kind === "session.updated" && payload.turnState === "started") {
    const turnId = typeof payload.turnId === "string" ? payload.turnId : null
    sqlite.prepare(turnSql.start).run(sessionId, turnId, event.created_at)
    return
  }
  if (!endsTurn(event, payload)) return
  const turnId = typeof payload.turnId === "string" ? payload.turnId : null
  const queueItemId = typeof payload.queueItemId === "string" ? payload.queueItemId : null
  if (isStale(sqlite, sessionId, turnId, queueItemId)) return
  sqlite.prepare(turnSql.end).run(sessionId)
}

const isStale = (
  sqlite: Database.Database,
  sessionId: string,
  turnId: string | null,
  queueItemId: string | null
): boolean => {
  if (queueItemId !== null) {
    return (
      runningRows.maybe(sqlite.prepare(turnSql.running).get(sessionId, queueItemId)) === undefined
    )
  }
  if (turnId === null) return false
  const live = liveTurnRows.maybe(sqlite.prepare(turnSql.current).get(sessionId))
  return live?.turn_id !== undefined && live.turn_id !== null && live.turn_id !== turnId
}

export const makeSessionTurnsService = (context: ServiceContext): SessionTurnsService => {
  const { sqlite } = context
  return {
    hasLiveTurn: (rawSessionId) =>
      attempt("hasLiveTurn", () => {
        const sessionId = canonicalUuid(rawSessionId)
        return sqlite.prepare(turnSql.live).get(sessionId, sessionId) !== undefined
      }),
    listLiveTurnSessions: Effect.suspend(() =>
      attempt("listLiveTurnSessions", () => [
        ...new Set(
          [turnSql.claimedSessions, turnSql.turnSessions].flatMap((sql) =>
            sessionRows.all(sqlite.prepare(sql).all()).map((row) => row.session_id)
          )
        )
      ])
    ),
    forgetEarlierServerTurns: Effect.suspend(() =>
      attempt("forgetEarlierServerTurns", () => {
        sqlite.transaction(() => {
          sqlite.prepare(turnSql.forgetAll).run()
          sqlite.prepare(turnSql.orphanRunning).run()
        })()
      })
    ),
    recordPromptAppContexts: (rawSessionId, queueItemId, delivered) =>
      attempt("recordPromptAppContexts", () => {
        sqlite
          .prepare(turnSql.recordContexts)
          .run(
            delivered.length === 0 ? null : JSON.stringify(delivered),
            canonicalUuid(rawSessionId),
            queueItemId
          )
      }),
    completeEndedPrompt: (rawSessionId, queueItemId) =>
      attempt(
        "completeEndedPrompt",
        () =>
          sqlite.prepare(turnSql.finishRunning).run(canonicalUuid(rawSessionId), queueItemId)
            .changes > 0
      ),
    forgetSessionTurn: (rawSessionId) =>
      attempt("forgetSessionTurn", () => {
        sqlite.prepare(turnSql.end).run(canonicalUuid(rawSessionId))
      }),
    finishPromptQueueItem: (rawSessionId, queueItemId, { delivered }) =>
      attempt("finishPromptQueueItem", () =>
        sqlite.transaction(() => {
          const sessionId = canonicalUuid(rawSessionId)
          const row = runningRows.maybe(sqlite.prepare(turnSql.running).get(sessionId, queueItemId))
          if (row === undefined) return false
          if (delivered) clearAppContexts(sqlite, sessionId, row)
          sqlite.prepare(turnSql.finish).run(sessionId, row.id)
          return true
        })()
      )
  }
}

interface RunningRow {
  readonly id: string
  readonly app_contexts: string | null
}

const runningRows = rowReader<RunningRow>({
  id: text,
  app_contexts: nullable(text)
})

const liveTurnRows = rowReader<{ readonly turn_id: string | null }>({ turn_id: nullable(text) })

const sessionRows = rowReader<{ readonly session_id: string }>({ session_id: text })

const clearAppContexts = (sqlite: Database.Database, sessionId: string, row: RunningRow): void => {
  if (row.app_contexts === null) return
  const delivered: unknown = JSON.parse(row.app_contexts)
  if (!Array.isArray(delivered)) return
  const clear = sqlite.prepare(turnSql.clearContext)
  for (const context of delivered) {
    if (typeof context !== "object" || context === null) continue
    const viewId: unknown = Reflect.get(context, "viewId")
    const revision: unknown = Reflect.get(context, "revision")
    if (typeof viewId === "string" && typeof revision === "number") {
      clear.run(sessionId, viewId, revision)
    }
  }
}

const runningFilter = "session_id = ? and state = 'processing' and steered = 0"

const turnSql = {
  start: `insert into session_turns (session_id, turn_id, started_at) values (?, ?, ?)
    on conflict(session_id) do update set turn_id = excluded.turn_id, started_at = excluded.started_at`,
  end: "delete from session_turns where session_id = ?",
  current: "select turn_id from session_turns where session_id = ?",
  running: `select id, app_contexts from prompt_queue_items where ${runningFilter} and id = ?`,
  finish: "delete from prompt_queue_items where session_id = ? and id = ? and state = 'processing'",
  finishRunning: `delete from prompt_queue_items
    where ${runningFilter} and claim_order is not null and id = ?`,
  recordContexts: `update prompt_queue_items set app_contexts = ? where ${runningFilter} and id = ?`,
  live: `select 1 from session_turns where session_id = ?
    union all select 1 from prompt_queue_items where ${runningFilter} and claim_order is not null
    limit 1`,
  claimedSessions: `select session_id from prompt_queue_items
    where state = 'processing' and steered = 0 and claim_order is not null order by claim_order`,
  turnSessions: "select session_id from session_turns order by rowid",
  forgetAll: "delete from session_turns",
  orphanRunning: "update prompt_queue_items set claim_order = null where claim_order is not null",
  clearContext:
    "delete from plugin_app_contexts where session_id = ? and view_id = ? and revision = ?"
}
