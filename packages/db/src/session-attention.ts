import {
  attentionAtTurnEnd,
  attentionBeforeTurnEnd,
  jsonRecord,
  settleAttention,
  type AttentionState,
  type AttentionStep
} from "@codevisor/chat-store"
import type Database from "better-sqlite3"

import { isBotConversation, projectBotConversationAttention } from "./bot-conversation-attention.js"
import { sessionGoalSnapshot } from "./chat-items.js"
import { integer, nullable, rowReader, text } from "./row-reader.js"
import type { SessionEventRow } from "./rows.js"
import { projectAgentCalls } from "./session-agent-calls.js"
import { projectSessionSidebarState } from "./session-sidebar-state.js"
import {
  announceFinishedTurn,
  endsAnnouncedTurn,
  recordTurnEnd,
  turnWasRunning
} from "./turn-finish.js"

export { projectSessionSidebarState } from "./session-sidebar-state.js"

export { ATTENTION_SETTLE_GRACE_MS } from "@codevisor/chat-store"

export const ensureSessionAttentionState = (sqlite: Database.Database, sessionId: string): void => {
  sqlite.prepare(attentionSql.ensure).run(sessionId)
}

const attentionRows = rowReader({
  attention_revision: integer,
  turn_active: integer,
  runtime_state: text,
  has_runtime_state: integer,
  current_mode_id: nullable(text),
  pending_plan_approval: integer,
  errored: integer,
  pending_finish: integer,
  settle_due_at: nullable(text),
  last_turn_failure: nullable(text)
})

const settleRows = rowReader({
  session_id: text,
  settle_due_at: nullable(text)
})

const settleDueRows = rowReader({ settle_due_at: nullable(text) })

const harnessRows = rowReader({ harness_id: text })

const stateFromRow = (row: ReturnType<typeof attentionRows.one>): AttentionState => ({
  revision: row.attention_revision,
  turnActive: row.turn_active === 1,
  runtimeState:
    row.runtime_state === "running" || row.runtime_state === "requires_action"
      ? row.runtime_state
      : "idle",
  hasRuntimeState: row.has_runtime_state === 1,
  currentModeId: row.current_mode_id,
  pendingPlanApproval: row.pending_plan_approval === 1,
  errored: row.errored === 1,
  pendingFinish: row.pending_finish === 1,
  settleDueAt: row.settle_due_at,
  lastTurnFailure:
    row.last_turn_failure === "error" || row.last_turn_failure === "usageLimit"
      ? row.last_turn_failure
      : null
})

export const readAttentionState = (
  sqlite: Database.Database,
  sessionId: string
): AttentionState | undefined => {
  const row = attentionRows.maybe(sqlite.prepare(attentionSql.bySession).get(sessionId))
  return row === undefined ? undefined : stateFromRow(row)
}

export const writeAttentionState = (
  sqlite: Database.Database,
  sessionId: string,
  state: AttentionState
): void => {
  sqlite
    .prepare(attentionSql.write)
    .run(
      state.revision,
      Number(state.turnActive),
      state.runtimeState,
      Number(state.hasRuntimeState),
      state.currentModeId,
      Number(state.pendingPlanApproval),
      Number(state.errored),
      Number(state.pendingFinish),
      state.settleDueAt,
      state.lastTurnFailure,
      sessionId
    )
}

const sessionIsHeld = (sqlite: Database.Database, sessionId: string): boolean =>
  sessionGoalSnapshot(sqlite, sessionId)?.status === "active"

const sessionHasQueuedPrompts = (sqlite: Database.Database, sessionId: string): boolean =>
  sqlite.prepare(queuedPromptSql).get(sessionId) !== undefined

const holdFacts = (sqlite: Database.Database, sessionId: string) => ({
  get held() {
    return sessionIsHeld(sqlite, sessionId)
  },
  get hasQueuedPrompts() {
    return sessionHasQueuedPrompts(sqlite, sessionId)
  }
})

const applyStep = (sqlite: Database.Database, sessionId: string, step: AttentionStep): void => {
  writeAttentionState(sqlite, sessionId, step.state)
  if (step.finishedTurn) announceFinishedTurn(sqlite, sessionId)
}

export const settleSessionAttention = (
  sqlite: Database.Database,
  sessionId: string,
  now: string
): { readonly settled: boolean; readonly nextDueAt?: string } => {
  const state = readAttentionState(sqlite, sessionId)
  if (state === undefined) return { settled: false }
  const step = settleAttention(state, holdFacts(sqlite, sessionId), now)
  applyStep(sqlite, sessionId, step)
  if (!step.finishedTurn)
    return step.nextDueAt === undefined
      ? { settled: false }
      : { settled: false, nextDueAt: step.nextDueAt }
  projectSessionSidebarState(sqlite, sessionId, now)
  return { settled: true }
}

export const listPendingAttentionSettles = (
  sqlite: Database.Database
): ReadonlyArray<{
  readonly sessionId: string
  readonly dueAt: string | null
}> =>
  settleRows
    .all(sqlite.prepare(attentionSql.pendingSettles).all())
    .map((row) => ({ sessionId: row.session_id, dueAt: row.settle_due_at }))

export const attentionSettleDeadline = (
  sqlite: Database.Database,
  sessionId: string
): string | undefined => {
  if (sessionHasQueuedPrompts(sqlite, sessionId)) return undefined
  return (
    settleDueRows.maybe(sqlite.prepare(attentionSql.settleDeadline).get(sessionId))
      ?.settle_due_at ?? undefined
  )
}

export const projectSessionAttention = (
  sqlite: Database.Database,
  event: SessionEventRow
): void => {
  const payload = jsonRecord(JSON.parse(event.payload))
  if (payload === undefined) return
  const sessionId = event.session_id
  ensureSessionAttentionState(sqlite, sessionId)
  const attentionEvent = { kind: event.kind, createdAt: event.created_at, payload }
  writeAttentionState(
    sqlite,
    sessionId,
    attentionBeforeTurnEnd(readAttentionState(sqlite, sessionId)!, attentionEvent)
  )
  projectAgentCalls(sqlite, event, payload)
  const announced = endsAnnouncedTurn(event, payload) && turnWasRunning(sqlite, sessionId)
  if (announced) recordTurnEnd(sqlite, event, payload)
  if (isBotConversation(sqlite, sessionId)) {
    projectBotConversationAttention(sqlite, event, payload)
    if (announced) announceFinishedTurn(sqlite, sessionId)
    return
  }
  const hold = holdFacts(sqlite, sessionId)
  const facts = {
    get harnessId() {
      return harnessRows.one(sqlite.prepare(harnessSql).get(sessionId)).harness_id
    },
    get turnHasPlan() {
      return sqlite.prepare(completedTurnPlanSql).get(sessionId, event.revision) !== undefined
    },
    get held() {
      return hold.held
    },
    get hasQueuedPrompts() {
      return hold.hasQueuedPrompts
    }
  }
  applyStep(
    sqlite,
    sessionId,
    attentionAtTurnEnd(readAttentionState(sqlite, sessionId)!, attentionEvent, facts)
  )
  applyStep(
    sqlite,
    sessionId,
    settleAttention(
      readAttentionState(sqlite, sessionId)!,
      holdFacts(sqlite, sessionId),
      event.created_at
    )
  )
}

const attentionSql = {
  ensure: `insert into session_attention (session_id, current_mode_id)
    select id, json_extract(config_selections, '$.mode') from sessions where id = ?
    on conflict do nothing`,
  bySession: "select * from session_attention where session_id = ?",
  write: `update session_attention set attention_revision = ?, turn_active = ?, runtime_state = ?,
    has_runtime_state = ?, current_mode_id = ?, pending_plan_approval = ?, errored = ?,
    pending_finish = ?, settle_due_at = ?, last_turn_failure = ?
    where session_id = ?`,
  pendingSettles:
    "select session_id, settle_due_at from session_attention where pending_finish = 1",
  settleDeadline:
    "select settle_due_at from session_attention where session_id = ? and pending_finish = 1 and turn_active = 0"
}

const queuedPromptSql = "select 1 from prompt_queue_items where session_id = ? limit 1"

const harnessSql = "select harness_id from sessions where id = ?"

const completedTurnPlanSql = `select 1 from session_events se
         join chat_parts cp on cp.item_id = se.chat_item_id and cp.kind = 'plan'
         where se.session_id = ? and se.revision = ?
           and cp.text is not null and length(cp.text) > 0
         limit 1`
