import {
  cardCategories,
  jsonRecord,
  quietAttention,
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
import { integer, nullable, real, rowReader, text } from "./row-reader.js"
import { readAttentionState, writeAttentionState } from "./session-attention.js"
import {
  bodySql,
  chatSql,
  chunkSql,
  entrySql,
  eventSql,
  headSql,
  receiptSql,
  sessionSql
} from "./sqlite-chat-sql.js"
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

const harnessRows = rowReader({ harness_id: text })

const usageRows = rowReader({
  usage_used: nullable(real),
  usage_size: nullable(real),
  input_tokens: nullable(real),
  cached_input_tokens: nullable(real),
  output_tokens: nullable(real),
  reasoning_output_tokens: nullable(real),
  total_tokens: nullable(real),
  cost_amount: nullable(real),
  cost_currency: nullable(text),
  cost_kind: nullable(text)
})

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
    recentItemIds: (limit) =>
      get(() => idRows.all(sqlite.prepare(chatSql.recent).all(chatId, limit)).map((row) => row.id)),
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
    latestAnswerKey: (itemId, kind) =>
      get(() => {
        const sql = kind === "answer" ? entrySql.latestAnswer : entrySql.latestCommentary
        return keyRows.maybe(sqlite.prepare(sql).get(itemId))?.entry_key
      }),
    cardEntries: (itemId) =>
      get(() => {
        const inCategory = sqlite.prepare(entrySql.inCategory)
        return [
          ...cardCategories.flatMap((category) => entryRows.all(inCategory.all(itemId, category))),
          ...entryRows.all(sqlite.prepare(entrySql.appTools).all(itemId))
        ].map(entryFromRow)
      }),
    entryCount: (itemId) =>
      get(() => countRows.one(sqlite.prepare(entrySql.count).get(itemId)).count),
    firstEntryKey: (itemId, category) =>
      get(() => keyRows.maybe(sqlite.prepare(entrySql.first).get(itemId, category))?.entry_key),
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
    usage: get(() => {
      const row = usageRows.one(sqlite.prepare(sessionSql.usage).get(chatId))
      return {
        used: row.usage_used,
        size: row.usage_size,
        inputTokens: row.input_tokens,
        cachedInputTokens: row.cached_input_tokens,
        outputTokens: row.output_tokens,
        reasoningOutputTokens: row.reasoning_output_tokens,
        totalTokens: row.total_tokens,
        costAmount: row.cost_amount,
        costCurrency: row.cost_currency,
        costKind: row.cost_kind
      }
    }),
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
    attention: get(() => {
      sqlite.prepare(chatSql.ensureAttention).run(chatId)
      return readAttentionState(connection, chatId) ?? quietAttention
    }),
    setAttention: (state) => Effect.sync(() => writeAttentionState(connection, chatId, state)),
    hasQueuedPrompts: get(() => sqlite.prepare(chatSql.queued).get(chatId) !== undefined),
    harnessId: get(
      () => harnessRows.maybe(sqlite.prepare(chatSql.harness).get(chatId))?.harness_id ?? ""
    ),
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
