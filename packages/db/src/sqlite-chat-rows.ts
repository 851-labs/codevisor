import {
  jsonRecord,
  type ChatBodyField,
  type ChatEntryRow,
  type ChatItemRow,
  type ChatRows,
  type ChatTextChunk,
  type SessionValue
} from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"

import { recordToolFileChanges } from "./file-change-projection.js"
import { clearFreshAgentSessionSql } from "./fresh-agent-sessions-service.js"
import { integer, nullable, rowReader, text } from "./row-reader.js"
import { recordTextMedia, recordToolMedia } from "./tool-media-projection.js"

const itemRows = rowReader({
  id: text,
  position: integer,
  role: text,
  message_id: nullable(text),
  status: text,
  created_at: text,
  updated_at: text,
  turn_id: nullable(text),
  started_at: nullable(text),
  completed_at: nullable(text),
  stop_reason: nullable(text),
  stop_detail: nullable(text),
  stop_kind: nullable(text),
  retryable: integer,
  attachments: nullable(text),
  has_details: integer,
  revision: integer,
  origin: nullable(text),
  attribution: nullable(text),
  sent_by_agent_id: nullable(text),
  sent_by_agent_machine_id: nullable(text),
  plan_proposed_at: nullable(text),
  plan_resumed_at: nullable(text)
})

const entryRows = rowReader({
  item_id: text,
  entry_key: text,
  position: integer,
  revision: integer,
  parent_id: text,
  category: text,
  phase: nullable(text),
  text_length: integer,
  payload: text
})

const chunkRows = rowReader({ position: integer, char_offset: integer, text })

const stateRows = rowReader({ next_position: integer, current_item_id: nullable(text) })

const idRows = rowReader({ id: text })

const itemIdRows = rowReader({ item_id: text })

const keyRows = rowReader({ entry_key: text })

const payloadRows = rowReader({ payload: text })

const valueRows = rowReader({ value: nullable(text) })

const revisionRows = rowReader({ revision: integer })

const seqRows = rowReader({ seq: integer })

const textRows = rowReader({ text: nullable(text) })

const countRows = rowReader({ count: integer })

const bodyFieldRows = rowReader({
  field: text,
  revision: integer,
  encoding: text,
  size_bytes: integer
})

const itemFromRow = (row: ReturnType<typeof itemRows.one>): ChatItemRow => ({
  id: row.id,
  position: row.position,
  role: isChatRole(row.role) ? row.role : "system",
  messageId: row.message_id,
  status: isChatStatus(row.status) ? row.status : "complete",
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  turnId: row.turn_id,
  startedAt: row.started_at,
  completedAt: row.completed_at,
  stopReason: row.stop_reason,
  stopDetail: row.stop_detail,
  stopKind: row.stop_kind,
  retryable: row.retryable === 1,
  attachments: row.attachments,
  hasDetails: row.has_details === 1,
  revision: row.revision,
  origin: row.origin,
  attribution: row.attribution,
  sentByAgentId: row.sent_by_agent_id,
  sentByAgentMachineId: row.sent_by_agent_machine_id,
  planProposedAt: row.plan_proposed_at,
  planResumedAt: row.plan_resumed_at
})

const entryFromRow = (row: ReturnType<typeof entryRows.one>): ChatEntryRow => ({
  itemId: row.item_id,
  key: row.entry_key,
  position: row.position,
  revision: row.revision,
  parentId: row.parent_id,
  category: row.category,
  phase: row.phase,
  textLength: row.text_length,
  payload: row.payload
})

const chunkFromRow = (row: ReturnType<typeof chunkRows.one>): ChatTextChunk => ({
  position: row.position,
  charOffset: row.char_offset,
  text: row.text
})

const sessionColumns: Readonly<Record<SessionValue, string>> = {
  sessionPlan: "session_plan",
  pendingQuestion: "pending_question",
  backgroundTasks: "background_tasks",
  goalState: "goal_state",
  lastEventAt: "last_event_at"
}

const itemValues = (row: ChatItemRow) => [
  row.position,
  row.role,
  row.messageId,
  row.status,
  row.createdAt,
  row.updatedAt,
  row.turnId,
  row.startedAt,
  row.completedAt,
  row.stopReason,
  row.stopDetail,
  row.stopKind,
  Number(row.retryable),
  row.attachments,
  Number(row.hasDetails),
  row.revision,
  row.origin,
  row.attribution,
  row.sentByAgentId,
  row.sentByAgentMachineId,
  row.planProposedAt,
  row.planResumedAt
]

const entryValues = (row: ChatEntryRow) => [
  row.itemId,
  row.key,
  row.position,
  row.revision,
  row.parentId,
  row.category,
  row.phase,
  row.textLength,
  row.payload
]

export const sqliteChatRows = (connection: Database.Database, chatId: string): ChatRows => {
  const sqlite = preparedOn(connection)
  const run = (sql: string, ...values: ReadonlyArray<unknown>) =>
    Effect.sync(() => {
      sqlite.prepare(sql).run(...values)
    })
  return {
    chatId,
    chatState: get(() => {
      sqlite.prepare(chatSql.ensureState).run(chatId)
      const row = stateRows.one(sqlite.prepare(chatSql.state).get(chatId))
      return { nextPosition: row.next_position, currentItemId: row.current_item_id }
    }),
    setChatState: (state) => run(chatSql.setState, state.nextPosition, state.currentItemId, chatId),
    item: (id) =>
      get(() => {
        const row = itemRows.maybe(sqlite.prepare(chatSql.item).get(id, chatId))
        return row === undefined ? undefined : itemFromRow(row)
      }),
    insertItem: (row) =>
      get(
        () => sqlite.prepare(chatSql.insertItem).run(row.id, chatId, ...itemValues(row)).changes > 0
      ),
    putItem: (row) => run(chatSql.putItem, ...itemValues(row), row.id, chatId),
    latestStreamingAssistant: get(
      () => idRows.maybe(sqlite.prepare(chatSql.latestStreaming).get(chatId))?.id
    ),
    userItemForMessage: (messageId) =>
      get(() => idRows.maybe(sqlite.prepare(chatSql.userByMessage).get(chatId, messageId))?.id),
    part: (itemId, kind) =>
      get(() => textRows.maybe(sqlite.prepare(chatSql.part).get(itemId, kind))?.text ?? undefined),
    putPart: (itemId, kind, partText) =>
      run(chatSql.putPart, `${itemId}:${kind}`, itemId, kind === "text" ? 0 : 1, kind, partText),
    route: (key) =>
      get(() => itemIdRows.maybe(sqlite.prepare(chatSql.route).get(chatId, key))?.item_id),
    setRoute: (key, itemId) => run(chatSql.setRoute, chatId, key, itemId),
    moveTurnRoutes: (from, to) => run(chatSql.moveTurnRoutes, to, chatId, from),
    entry: (itemId, key) =>
      get(() => {
        const row = entryRows.maybe(sqlite.prepare(entrySql.one).get(itemId, key))
        return row === undefined ? undefined : entryFromRow(row)
      }),
    insertEntry: (row) =>
      get(() => sqlite.prepare(entrySql.insert).run(...entryValues(row)).changes > 0),
    putEntry: (row) => run(entrySql.put, ...entryValues(row)),
    deleteEntry: (itemId, key) => run(entrySql.delete, itemId, key),
    latestTextEntryKey: (itemId, parentId) =>
      get(
        () => keyRows.maybe(sqlite.prepare(entrySql.latestText).get(itemId, parentId))?.entry_key
      ),
    textEntries: (itemId, parentId) =>
      get(() =>
        entryRows.all(sqlite.prepare(entrySql.texts).all(itemId, parentId)).map(entryFromRow)
      ),
    entriesInCategory: (itemId, category) =>
      get(() =>
        entryRows.all(sqlite.prepare(entrySql.inCategory).all(itemId, category)).map(entryFromRow)
      ),
    entryCount: (itemId) =>
      get(() => countRows.one(sqlite.prepare(entrySql.count).get(itemId)).count),
    firstEntryKey: (itemId, category) =>
      get(() => keyRows.maybe(sqlite.prepare(entrySql.first).get(itemId, category))?.entry_key),
    appToolEntries: (itemId) =>
      get(() => entryRows.all(sqlite.prepare(entrySql.appTools).all(itemId)).map(entryFromRow)),
    head: (itemId, parentId) =>
      get(() => keyRows.maybe(sqlite.prepare(headSql.one).get(itemId, parentId))?.entry_key),
    setHead: (itemId, parentId, key) => run(headSql.set, itemId, parentId, key),
    deleteHead: (itemId, parentId) => run(headSql.delete, itemId, parentId),
    lastTextChunk: (itemId, key) =>
      get(() => {
        const row = chunkRows.maybe(sqlite.prepare(chunkSql.last).get(itemId, key))
        return row === undefined ? undefined : chunkFromRow(row)
      }),
    putTextChunk: (itemId, key, chunk) =>
      run(chunkSql.put, itemId, key, chunk.position, chunk.charOffset, chunk.text),
    deleteTextChunks: (itemId, key) => run(chunkSql.delete, itemId, key),
    textChunks: (itemId, key, from, limit) =>
      get(() =>
        chunkRows.all(sqlite.prepare(chunkSql.page).all(itemId, key, from, limit)).map(chunkFromRow)
      ),
    bodyFields: (itemId, key) =>
      get(() =>
        bodyFieldRows
          .all(sqlite.prepare(bodySql.fields).all(itemId, key))
          .map((row): ChatBodyField => ({
            field: row.field,
            revision: row.revision,
            encoding: row.encoding === "json" ? "json" : "text",
            sizeBytes: row.size_bytes
          }))
      ),
    deleteBodyField: (itemId, key, field) =>
      Effect.sync(() => {
        sqlite.prepare(bodySql.deleteChunks).run(itemId, key, field)
        sqlite.prepare(bodySql.deleteField).run(itemId, key, field)
      }),
    putBodyField: (itemId, key, field, chunks) =>
      Effect.sync(() => {
        sqlite
          .prepare(bodySql.insertField)
          .run(itemId, key, field.field, field.revision, field.encoding, field.sizeBytes)
        const insert = sqlite.prepare(bodySql.insertChunk)
        chunks.forEach((chunk, position) => insert.run(itemId, key, field.field, position, chunk))
      }),
    sessionValue: (name) =>
      get(() => valueRows.maybe(sqlite.prepare(sessionValueSql(name)).get(chatId))?.value ?? null),
    setSessionValue: (name, value) =>
      run(`update sessions set ${sessionColumns[name]} = ? where id = ?`, value, chatId),
    addUsage: (usage) =>
      run(
        sessionSql.addUsage,
        usage.used,
        usage.size,
        usage.inputTokens,
        usage.cachedInputTokens,
        usage.outputTokens,
        usage.reasoningOutputTokens,
        usage.totalTokens,
        usage.costAmount,
        usage.costCurrency,
        usage.costKind,
        chatId
      ),
    sessionState: (key) =>
      get(() => payloadRows.maybe(sqlite.prepare(sessionSql.state).get(chatId, key))?.payload),
    saveSessionState: (key, revision, payload) =>
      run(sessionSql.saveState, chatId, key, revision, payload),
    receipt: (journal) =>
      get(() => seqRows.maybe(sqlite.prepare(receiptSql.read).get(journal, chatId))?.seq ?? 0),
    setReceipt: (journal, sequence) => run(receiptSql.record, journal, chatId, sequence),
    nextRevision: get(
      () => revisionRows.one(sqlite.prepare(sessionSql.bumpRevision).get(chatId)).revision
    ),
    insertEvent: (row) =>
      run(
        eventSql.insert,
        row.session_id,
        row.revision,
        row.global_event_id,
        row.server_id,
        row.kind,
        row.created_at,
        row.payload,
        row.chat_item_id
      ),
    linkEventItem: (revision, itemId) => run(eventSql.linkItem, itemId, chatId, revision),
    transcriptStateMigrated: get(() => sqlite.prepare(chatSql.migrated).get() !== undefined),
    onTurnStarted: run(clearFreshAgentSessionSql, chatId),
    onWorkedDetail: (event, payload, itemId) =>
      Effect.sync(() => {
        const record = jsonRecord(payload) ?? {}
        recordToolMedia(connection, event, record, itemId)
        recordToolFileChanges(connection, event, record, itemId)
      }),
    onTextRewritten: (event, payload, itemId) =>
      Effect.sync(() => recordTextMedia(connection, event, jsonRecord(payload) ?? {}, itemId))
  }
}

const get = <A>(read: () => A) => Effect.sync(read)

const chatRoles: ReadonlySet<string> = new Set(["user", "assistant", "system", "tool"])

const chatStatuses: ReadonlySet<string> = new Set(["streaming", "complete", "failed"])

const isChatRole = (value: string): value is ChatItemRow["role"] => chatRoles.has(value)

const isChatStatus = (value: string): value is ChatItemRow["status"] => chatStatuses.has(value)

const statementCaches = new WeakMap<Database.Database, Map<string, Database.Statement>>()

const preparedOn = (connection: Database.Database) => {
  let cache = statementCaches.get(connection)
  if (cache === undefined) {
    cache = new Map()
    statementCaches.set(connection, cache)
  }
  const statements = cache
  return {
    prepare: (sql: string): Database.Statement => {
      let statement = statements.get(sql)
      if (statement === undefined) {
        statement = connection.prepare(sql)
        statements.set(sql, statement)
      }
      return statement
    }
  }
}

const sessionValueSql = (name: SessionValue): string =>
  `select ${sessionColumns[name]} as value from sessions where id = ?`

const itemColumns = `position, role, message_id, status, created_at, updated_at, turn_id,
  started_at, completed_at, stop_reason, stop_detail, stop_kind, retryable, attachments,
  has_details, revision, origin, attribution, sent_by_agent_id, sent_by_agent_machine_id,
  plan_proposed_at, plan_resumed_at`

const chatSql = {
  ensureState: `insert into session_chat_state (session_id, next_position, current_item_id)
    values (?, 0, null) on conflict(session_id) do nothing`,
  state: "select next_position, current_item_id from session_chat_state where session_id = ?",
  setState:
    "update session_chat_state set next_position = ?, current_item_id = ? where session_id = ?",
  item: `select id, ${itemColumns} from chat_items where id = ? and session_id = ?`,
  insertItem: `insert into chat_items (id, session_id, ${itemColumns})
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do nothing`,
  putItem: `update chat_items set position = ?, role = ?, message_id = ?, status = ?,
    created_at = ?, updated_at = ?, turn_id = ?, started_at = ?, completed_at = ?,
    stop_reason = ?, stop_detail = ?, stop_kind = ?, retryable = ?, attachments = ?,
    has_details = ?, revision = ?, origin = ?, attribution = ?, sent_by_agent_id = ?,
    sent_by_agent_machine_id = ?, plan_proposed_at = ?, plan_resumed_at = ?
    where id = ? and session_id = ?`,
  latestStreaming: `select id from chat_items
    where session_id = ? and role = 'assistant' and status = 'streaming'
    order by position desc limit 1`,
  userByMessage:
    "select id from chat_items where session_id = ? and role = 'user' and message_id = ? limit 1",
  putPart: `insert into chat_parts (id, item_id, position, kind, text, data_json, revision)
    values (?, ?, ?, ?, ?, null, 1)
    on conflict(item_id, position) do update set
      kind = excluded.kind, text = excluded.text, revision = chat_parts.revision + 1`,
  route: "select item_id from chat_item_routes where session_id = ? and route_key = ?",
  part: "select text from chat_parts where item_id = ? and kind = ? order by position limit 1",
  setRoute: `insert into chat_item_routes (session_id, route_key, item_id) values (?, ?, ?)
    on conflict(session_id, route_key) do update set item_id = excluded.item_id`,
  moveTurnRoutes: `update chat_item_routes set item_id = ?
    where session_id = ? and item_id = ? and route_key like 'turn:%'`,
  migrated:
    "select 1 from backfill_jobs where id = 'persisted-transcript-state-v1' and state = 'completed'"
}

const entryColumns =
  "item_id, entry_key, position, revision, parent_id, category, phase, text_length, payload"

const entrySql = {
  one: `select ${entryColumns} from transcript_entries where item_id = ? and entry_key = ?`,
  insert: `insert into transcript_entries (${entryColumns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(item_id, entry_key) do nothing`,
  put: `insert into transcript_entries (${entryColumns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(item_id, entry_key) do update set position = excluded.position,
      revision = excluded.revision, parent_id = excluded.parent_id, category = excluded.category,
      phase = excluded.phase, text_length = excluded.text_length, payload = excluded.payload`,
  delete: "delete from transcript_entries where item_id = ? and entry_key = ?",
  latestText: `select entry_key from transcript_entries
    where item_id = ? and parent_id = ? and category = 'text' order by position desc limit 1`,
  inCategory: `select ${entryColumns} from transcript_entries
    where item_id = ? and category = ? order by position`,
  count: "select count(*) as count from transcript_entries where item_id = ?",
  first: `select entry_key from transcript_entries
    where item_id = ? and category = ? order by position limit 1`,
  appTools: `select ${entryColumns} from transcript_entries
    where item_id = ? and category = 'tool' and payload like '%"codevisorExecution"%"apps"%'
    order by position`,
  texts: `select ${entryColumns} from transcript_entries
    where item_id = ? and parent_id = ? and category = 'text'`
}

const headSql = {
  one: "select entry_key from transcript_heads where item_id = ? and parent_id = ?",
  set: `insert into transcript_heads (item_id, parent_id, entry_key, category) values (?, ?, ?, 'text')
    on conflict(item_id, parent_id) do update set entry_key = excluded.entry_key`,
  delete: "delete from transcript_heads where item_id = ? and parent_id = ?"
}

const chunkSql = {
  last: `select position, char_offset, text from transcript_text_chunks
    where item_id = ? and entry_key = ? order by position desc limit 1`,
  put: `insert into transcript_text_chunks (item_id, entry_key, position, char_offset, text)
    values (?, ?, ?, ?, ?)
    on conflict(item_id, entry_key, position) do update set
      char_offset = excluded.char_offset, text = excluded.text`,
  delete: "delete from transcript_text_chunks where item_id = ? and entry_key = ?",
  page: `select position, char_offset, text from transcript_text_chunks
    where item_id = ? and entry_key = ? and position >= ? order by position limit ?`
}

const bodySql = {
  fields: `select field, revision, encoding, size_bytes from transcript_body_fields
    where item_id = ? and entry_key = ? order by field`,
  deleteChunks:
    "delete from transcript_body_chunks where item_id = ? and entry_key = ? and field = ?",
  deleteField:
    "delete from transcript_body_fields where item_id = ? and entry_key = ? and field = ?",
  insertField: `insert into transcript_body_fields (item_id, entry_key, field, revision, encoding, size_bytes)
    values (?, ?, ?, ?, ?, ?)`,
  insertChunk:
    "insert into transcript_body_chunks (item_id, entry_key, field, position, text) values (?, ?, ?, ?, ?)"
}

const sessionSql = {
  addUsage: `update sessions set
    usage_used = coalesce(?, usage_used), usage_size = coalesce(?, usage_size),
    input_tokens = coalesce(?, input_tokens),
    cached_input_tokens = coalesce(?, cached_input_tokens),
    output_tokens = coalesce(?, output_tokens),
    reasoning_output_tokens = coalesce(?, reasoning_output_tokens),
    total_tokens = coalesce(?, total_tokens),
    cost_amount = coalesce(?, cost_amount),
    cost_currency = coalesce(?, cost_currency),
    cost_kind = coalesce(?, cost_kind)
    where id = ?`,
  state: "select payload from session_state where session_id = ? and state_key = ?",
  saveState: `insert into session_state (session_id, state_key, revision, payload) values (?, ?, ?, ?)
    on conflict(session_id, state_key) do update set
      revision = excluded.revision, payload = excluded.payload`,
  bumpRevision: "update sessions set revision = revision + 1 where id = ? returning revision"
}

const receiptSql = {
  read: "select seq from runner_event_receipts where journal_id = ? and route = ?",
  record: `insert into runner_event_receipts (journal_id, route, seq) values (?, ?, ?)
    on conflict(journal_id, route) do update set seq = max(seq, excluded.seq)`
}

const eventSql = {
  insert: `insert into session_events (
    session_id, revision, global_event_id, server_id, kind, created_at, payload, chat_item_id
  ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
  linkItem: "update session_events set chat_item_id = ? where session_id = ? and revision = ?"
}
