import {
  conformanceScript,
  emptyMemoryChat,
  memoryChatRows,
  projectChatAttention,
  projectChatEvent,
  type ChatEventRow,
  type MemoryChat
} from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect } from "effect"
import { expect, it } from "vitest"

import { readAttentionState } from "./session-attention.js"
import { memoryDatabase, run } from "./test-support.js"

interface ChatDump {
  readonly state: unknown
  readonly items: ReadonlyArray<unknown>
  readonly parts: ReadonlyArray<unknown>
  readonly routes: ReadonlyArray<unknown>
  readonly entries: ReadonlyArray<unknown>
  readonly heads: ReadonlyArray<unknown>
  readonly texts: ReadonlyArray<unknown>
  readonly bodies: ReadonlyArray<unknown>
  readonly values: unknown
  readonly links: ReadonlyArray<unknown>
}

const byKey = <A>(rows: ReadonlyArray<A>, key: (row: A) => string) =>
  rows.toSorted((left, right) => key(left).localeCompare(key(right)))

const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const textOrNull = (value: unknown) => (typeof value === "string" ? value : null)

const split = (address: string) => address.split("\u0000")

const sqliteDump = (sqlite: Database.Database, sessionId: string, base: number): ChatDump => {
  const all = (sql: string, ...values: ReadonlyArray<unknown>) =>
    sqlite
      .prepare(sql)
      .all(...values)
      .filter(isRow)
  const items = all("select * from chat_items where session_id = ? order by position", sessionId)
  const position = new Map(items.map((item) => [String(item.id), Number(item.position)]))
  const ref = (id: unknown) => position.get(String(id)) ?? `missing:${String(id)}`
  const itemIds = items.map((item) => item.id)
  const inItems = `(${itemIds.map(() => "?").join(",")})`
  const state = all(
    "select next_position, current_item_id from session_chat_state where session_id = ?",
    sessionId
  )[0]!
  const session = all(
    "select session_plan, pending_question, background_tasks, goal_state, usage_used, usage_size, cost_amount, cost_currency, cost_kind from sessions where id = ?",
    sessionId
  )[0]!
  return {
    state: {
      nextPosition: state.next_position,
      current: state.current_item_id === null ? null : ref(state.current_item_id)
    },
    items: items.map((item) => ({
      position: item.position,
      role: item.role,
      messageId: item.message_id,
      status: item.status,
      turnId: item.turn_id,
      stopReason: item.stop_reason,
      stopDetail: item.stop_detail,
      stopKind: item.stop_kind,
      retryable: item.retryable === 1,
      attachments: item.attachments,
      hasDetails: item.has_details === 1,
      revision: item.revision,
      planProposed: item.plan_proposed_at !== null,
      planResumed: item.plan_resumed_at !== null
    })),
    parts: byKey(
      all(
        `select item_id, kind, text, revision from chat_parts where item_id in ${inItems}`,
        ...itemIds
      ).map((part) => ({
        item: ref(part.item_id),
        kind: part.kind,
        text: part.text,
        revision: part.revision
      })),
      (part) => `${String(part.item)}:${String(part.kind)}`
    ),
    routes: byKey(
      all("select route_key, item_id from chat_item_routes where session_id = ?", sessionId).map(
        (route) => ({
          key: String(route.route_key).replace(
            /^steered:(.+)$/,
            (_, id: string) => `steered:${String(ref(id))}`
          ),
          item: ref(route.item_id)
        })
      ),
      (route) => route.key
    ),
    entries: byKey(
      all(`select * from transcript_entries where item_id in ${inItems}`, ...itemIds).map(
        (entry) => ({
          item: ref(entry.item_id),
          key: String(entry.entry_key).replace(
            /^text:(\d+)$/,
            (_, revision: string) => `text:${Number(revision) - base}`
          ),
          position:
            Number(entry.position) === 0 || Number(entry.position) === 1
              ? entry.position
              : Number(entry.position) - base,
          revision: Number(entry.revision) === 0 ? 0 : Number(entry.revision) - base,
          parent: entry.parent_id,
          category: entry.category,
          phase: entry.phase,
          textLength: entry.text_length,
          payload: entry.payload
        })
      ),
      (entry) => `${String(entry.item)}:${entry.key}`
    ),
    heads: byKey(
      all(
        `select item_id, parent_id, entry_key from transcript_heads where item_id in ${inItems}`,
        ...itemIds
      ).map((head) => ({
        item: ref(head.item_id),
        parent: head.parent_id,
        key: String(head.entry_key).replace(
          /^text:(\d+)$/,
          (_, revision: string) => `text:${Number(revision) - base}`
        )
      })),
      (head) => `${String(head.item)}:${String(head.parent)}`
    ),
    texts: byKey(
      all(
        `select item_id, entry_key, group_concat(text, '') as text, count(*) as chunks from (select * from transcript_text_chunks where item_id in ${inItems} order by position) group by item_id, entry_key`,
        ...itemIds
      ).map((text) => ({
        item: ref(text.item_id),
        key: String(text.entry_key).replace(
          /^text:(\d+)$/,
          (_, revision: string) => `text:${Number(revision) - base}`
        ),
        text: text.text,
        chunks: text.chunks
      })),
      (text) => `${String(text.item)}:${text.key}`
    ),
    bodies: byKey(
      all(
        `select item_id, entry_key, field, revision, encoding, size_bytes from transcript_body_fields where item_id in ${inItems}`,
        ...itemIds
      ).map((body) => ({
        item: ref(body.item_id),
        key: body.entry_key,
        field: body.field,
        revision: Number(body.revision) - base,
        encoding: body.encoding,
        size: body.size_bytes
      })),
      (body) => `${String(body.item)}:${String(body.key)}:${String(body.field)}`
    ),
    values: {
      sessionPlan: session.session_plan,
      pendingQuestion: session.pending_question,
      backgroundTasks: session.background_tasks,
      goalState: session.goal_state,
      used: session.usage_used,
      size: session.usage_size,
      costAmount: session.cost_amount,
      costCurrency: session.cost_currency,
      costKind: session.cost_kind
    },
    links: all(
      "select revision, chat_item_id from session_events where session_id = ? and revision > ? order by revision",
      sessionId,
      base
    ).map((link) => ({
      revision: Number(link.revision) - base,
      item: link.chat_item_id === null ? null : ref(link.chat_item_id)
    }))
  }
}

const memoryDump = (chat: MemoryChat, base: number): ChatDump => {
  const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)
  const position = new Map(items.map((item) => [item.id, item.position]))
  const ref = (id: string) => position.get(id) ?? `missing:${id}`
  const rebase = (key: string) =>
    key.replace(/^text:(\d+)$/, (_, revision: string) => `text:${Number(revision) - base}`)
  return {
    state: {
      nextPosition: chat.state.nextPosition,
      current: chat.state.currentItemId === null ? null : ref(chat.state.currentItemId)
    },
    items: items.map((item) => ({
      position: item.position,
      role: item.role,
      messageId: item.messageId,
      status: item.status,
      turnId: item.turnId,
      stopReason: item.stopReason,
      stopDetail: item.stopDetail,
      stopKind: item.stopKind,
      retryable: item.retryable,
      attachments: item.attachments,
      hasDetails: item.hasDetails,
      revision: item.revision,
      planProposed: item.planProposedAt !== null,
      planResumed: item.planResumedAt !== null
    })),
    parts: byKey(
      [...chat.parts.entries()].map(([address, part]) => {
        const [itemId, kind] = split(address)
        return { item: ref(itemId!), kind, text: part.text, revision: part.revision }
      }),
      (part) => `${String(part.item)}:${String(part.kind)}`
    ),
    routes: byKey(
      [...chat.routes.entries()].map(([key, itemId]) => ({
        key: key.replace(/^steered:(.+)$/, (_, id: string) => `steered:${String(ref(id))}`),
        item: ref(itemId)
      })),
      (route) => route.key
    ),
    entries: byKey(
      [...chat.entries.values()].map((entry) => ({
        item: ref(entry.itemId),
        key: rebase(entry.key),
        position:
          entry.position === 0 || entry.position === 1 ? entry.position : entry.position - base,
        revision: entry.revision === 0 ? 0 : entry.revision - base,
        parent: entry.parentId,
        category: entry.category,
        phase: entry.phase,
        textLength: entry.textLength,
        payload: entry.payload
      })),
      (entry) => `${String(entry.item)}:${entry.key}`
    ),
    heads: byKey(
      [...chat.heads.entries()].map(([address, key]) => {
        const [itemId, parent] = split(address)
        return { item: ref(itemId!), parent, key: rebase(key) }
      }),
      (head) => `${String(head.item)}:${String(head.parent)}`
    ),
    texts: byKey(
      [...chat.chunks.entries()]
        .filter(([, chunks]) => chunks.length > 0)
        .map(([address, chunks]) => {
          const [itemId, key] = split(address)
          return {
            item: ref(itemId!),
            key: rebase(key!),
            text: chunks.map((chunk) => chunk.text).join(""),
            chunks: chunks.length
          }
        }),
      (text) => `${String(text.item)}:${text.key}`
    ),
    bodies: byKey(
      [...chat.bodies.entries()].map(([address, body]) => {
        const [itemId, key, field] = split(address)
        return {
          item: ref(itemId!),
          key,
          field,
          revision: body.field.revision - base,
          encoding: body.field.encoding,
          size: body.field.sizeBytes
        }
      }),
      (body) => `${String(body.item)}:${String(body.key)}:${String(body.field)}`
    ),
    values: {
      sessionPlan: chat.values.get("sessionPlan") ?? null,
      pendingQuestion: chat.values.get("pendingQuestion") ?? null,
      backgroundTasks: chat.values.get("backgroundTasks") ?? null,
      goalState: chat.values.get("goalState") ?? null,
      used: chat.usage.used,
      size: chat.usage.size,
      costAmount: chat.usage.costAmount,
      costCurrency: chat.usage.costCurrency,
      costKind: chat.usage.costKind
    },
    links: chat.events.map((event) => ({
      revision: event.revision - base,
      item: event.chat_item_id === null ? null : ref(event.chat_item_id)
    }))
  }
}

it("projects a scripted chat into the same rows in SQLite and in the reference backend", async () => {
  const { sqlite, db, session } = await memoryDatabase()
  const sessionRow = (sql: string): Record<string, unknown> => {
    const row: unknown = sqlite.prepare(sql).get(session.id)
    return isRow(row) ? row : {}
  }
  const base = Number(sessionRow("select revision from sessions where id = ?").revision)
  const chat = emptyMemoryChat()
  chat.revision = base
  const initial = sessionRow(
    "select session_plan, pending_question, background_tasks, goal_state from sessions where id = ?"
  )
  chat.values.set("sessionPlan", textOrNull(initial.session_plan))
  chat.values.set("pendingQuestion", textOrNull(initial.pending_question))
  chat.values.set("backgroundTasks", textOrNull(initial.background_tasks))
  chat.values.set("goalState", textOrNull(initial.goal_state))
  const rows = memoryChatRows(chat, session.id)

  for (const { kind, payload } of conformanceScript) {
    await run(db.appendEvent(kind, session.id, payload))
    const revision = Effect.runSync(rows.nextRevision)
    const event: ChatEventRow = {
      session_id: session.id,
      revision,
      global_event_id: null,
      server_id: "local",
      kind,
      created_at: "2026-01-01T00:00:00.000Z",
      payload: JSON.stringify(payload),
      chat_item_id: null
    }
    Effect.runSync(rows.insertEvent(event))
    const itemId = Effect.runSync(projectChatEvent(rows, event))
    Effect.runSync(projectChatAttention(rows, event, itemId))
  }

  expect(memoryDump(chat, base)).toEqual(sqliteDump(sqlite, session.id, base))
  const { settleDueAt: memorySettle, ...memoryAttention } = chat.attention
  const { settleDueAt: sqliteSettle, ...sqliteAttention } = readAttentionState(sqlite, session.id)!
  expect(memoryAttention).toEqual(sqliteAttention)
  expect(memorySettle === null).toBe(sqliteSettle === null)
  expect(memoryAttention.revision).toBeGreaterThan(0)
}, 30_000)
