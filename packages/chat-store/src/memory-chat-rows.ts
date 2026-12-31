import { Effect } from "effect"

import { quietAttention, type AttentionState } from "./attention.js"
import {
  cardCategories,
  type AnswerKind,
  type ChatBodyField,
  type ChatEntryRow,
  type ChatEventRow,
  type ChatItemRow,
  type ChatRows,
  type ChatState,
  type ChatTextChunk,
  type ChatUsage,
  type SessionValue
} from "./chat-rows.js"

export interface MemoryChat {
  state: ChatState
  revision: number
  readonly items: Map<string, ChatItemRow>
  readonly parts: Map<string, { readonly text: string; readonly revision: number }>
  readonly routes: Map<string, string>
  readonly entries: Map<string, ChatEntryRow>
  readonly heads: Map<string, string>
  readonly chunks: Map<string, Array<ChatTextChunk>>
  readonly bodies: Map<
    string,
    { readonly field: ChatBodyField; readonly chunks: ReadonlyArray<string> }
  >
  readonly values: Map<SessionValue, string | null>
  usage: ChatUsage
  readonly sessionState: Map<string, { readonly revision: number; readonly payload: string }>
  readonly events: Array<ChatEventRow>
  readonly receipts: Map<string, number>
  attention: AttentionState
}

const noUsage: ChatUsage = {
  used: null,
  size: null,
  inputTokens: null,
  cachedInputTokens: null,
  outputTokens: null,
  reasoningOutputTokens: null,
  totalTokens: null,
  costAmount: null,
  costCurrency: null,
  costKind: null
}

export const emptyMemoryChat = (): MemoryChat => ({
  state: { nextPosition: 0, currentItemId: null },
  revision: 0,
  items: new Map(),
  parts: new Map(),
  routes: new Map(),
  entries: new Map(),
  heads: new Map(),
  chunks: new Map(),
  bodies: new Map(),
  values: new Map(),
  usage: noUsage,
  sessionState: new Map(),
  events: [],
  receipts: new Map(),
  attention: quietAttention
})

const pair = (left: string, right: string) => `${left}\u0000${right}`

const mergeUsage = (current: ChatUsage, next: ChatUsage): ChatUsage => ({
  used: next.used ?? current.used,
  size: next.size ?? current.size,
  inputTokens: next.inputTokens ?? current.inputTokens,
  cachedInputTokens: next.cachedInputTokens ?? current.cachedInputTokens,
  outputTokens: next.outputTokens ?? current.outputTokens,
  reasoningOutputTokens: next.reasoningOutputTokens ?? current.reasoningOutputTokens,
  totalTokens: next.totalTokens ?? current.totalTokens,
  costAmount: next.costAmount ?? current.costAmount,
  costCurrency: next.costCurrency ?? current.costCurrency,
  costKind: next.costKind ?? current.costKind
})

const entriesOf = (chat: MemoryChat, itemId: string, parentId: string) =>
  [...chat.entries.values()].filter(
    (entry) => entry.itemId === itemId && entry.parentId === parentId && entry.category === "text"
  )

const answerKind = (entry: ChatEntryRow): AnswerKind =>
  entry.phase === "commentary" ? "commentary" : "answer"

const inCategory = (chat: MemoryChat, itemId: string, category: string) =>
  [...chat.entries.values()]
    .filter((entry) => entry.itemId === itemId && entry.category === category)
    .toSorted((left, right) => left.position - right.position)

const sync = <A>(read: () => A) => Effect.sync(read)

export const memoryChatRows = (chat: MemoryChat, chatId = "chat"): ChatRows => {
  return {
    chatId,
    chatState: sync(() => chat.state),
    setChatState: (state) =>
      sync(() => {
        chat.state = state
      }),
    item: (id) => sync(() => chat.items.get(id)),
    insertItem: (row) =>
      sync(() => {
        if (chat.items.has(row.id)) return false
        chat.items.set(row.id, row)
        return true
      }),
    putItem: (row) =>
      sync(() => {
        if (chat.items.has(row.id)) chat.items.set(row.id, row)
      }),
    latestStreamingAssistant: sync(
      () =>
        [...chat.items.values()]
          .filter((item) => item.role === "assistant" && item.status === "streaming")
          .toSorted((left, right) => right.position - left.position)[0]?.id
    ),
    recentItemIds: (limit) =>
      sync(() =>
        [...chat.items.values()]
          .toSorted((left, right) => right.position - left.position)
          .slice(0, limit)
          .map((item) => item.id)
      ),
    userItemForMessage: (messageId) =>
      sync(
        () =>
          [...chat.items.values()].find(
            (item) => item.role === "user" && item.messageId === messageId
          )?.id
      ),
    part: (itemId, kind) => sync(() => chat.parts.get(pair(itemId, kind))?.text),
    putPart: (itemId, kind, text) =>
      sync(() => {
        const key = pair(itemId, kind)
        chat.parts.set(key, { text, revision: (chat.parts.get(key)?.revision ?? 0) + 1 })
      }),
    route: (key) => sync(() => chat.routes.get(key)),
    setRoute: (key, itemId) =>
      sync(() => {
        chat.routes.set(key, itemId)
      }),
    moveTurnRoutes: (from, to) =>
      sync(() => {
        for (const [key, itemId] of chat.routes) {
          if (key.startsWith("turn:") && itemId === from) chat.routes.set(key, to)
        }
      }),
    entry: (itemId, key) => sync(() => chat.entries.get(pair(itemId, key))),
    insertEntry: (row) =>
      sync(() => {
        const key = pair(row.itemId, row.key)
        if (chat.entries.has(key)) return false
        chat.entries.set(key, row)
        return true
      }),
    putEntry: (row) =>
      sync(() => {
        chat.entries.set(pair(row.itemId, row.key), row)
      }),
    deleteEntry: (itemId, key) =>
      sync(() => {
        chat.entries.delete(pair(itemId, key))
      }),
    latestTextEntryKey: (itemId, parentId) =>
      sync(
        () =>
          entriesOf(chat, itemId, parentId).toSorted(
            (left, right) => right.position - left.position
          )[0]?.key
      ),
    latestAnswerKey: (itemId, kind) =>
      sync(
        () =>
          entriesOf(chat, itemId, "")
            .filter((entry) => entry.textLength > 0 && answerKind(entry) === kind)
            .toSorted((left, right) => right.position - left.position)[0]?.key
      ),
    cardEntries: (itemId) =>
      sync(() =>
        [...cardCategories, "tool"].flatMap((category) => inCategory(chat, itemId, category))
      ),
    entryCount: (itemId) =>
      sync(() => [...chat.entries.values()].filter((entry) => entry.itemId === itemId).length),
    firstEntryKey: (itemId, category) => sync(() => inCategory(chat, itemId, category)[0]?.key),
    head: (itemId, parentId) => sync(() => chat.heads.get(pair(itemId, parentId))),
    setHead: (itemId, parentId, key) =>
      sync(() => {
        chat.heads.set(pair(itemId, parentId), key)
      }),
    deleteHead: (itemId, parentId) =>
      sync(() => {
        chat.heads.delete(pair(itemId, parentId))
      }),
    lastTextChunk: (itemId, key) => sync(() => chat.chunks.get(pair(itemId, key))?.at(-1)),
    putTextChunk: (itemId, key, chunk) =>
      sync(() => {
        const chunks = chat.chunks.get(pair(itemId, key)) ?? []
        chat.chunks.set(
          pair(itemId, key),
          [...chunks.filter((other) => other.position !== chunk.position), chunk].toSorted(
            (left, right) => left.position - right.position
          )
        )
      }),
    deleteTextChunks: (itemId, key) =>
      sync(() => {
        chat.chunks.delete(pair(itemId, key))
      }),
    textChunks: (itemId, key, from, limit) =>
      sync(() =>
        (chat.chunks.get(pair(itemId, key)) ?? [])
          .filter((chunk) => chunk.position >= from)
          .slice(0, limit)
      ),
    bodyFields: (itemId, key) =>
      sync(() =>
        [...chat.bodies.entries()]
          .filter(([address]) => address.startsWith(`${pair(itemId, key)}\u0000`))
          .map(([, body]) => body.field)
          .toSorted((left, right) => left.field.localeCompare(right.field))
      ),
    deleteBodyField: (itemId, key, field) =>
      sync(() => {
        chat.bodies.delete(pair(pair(itemId, key), field))
      }),
    putBodyField: (itemId, key, field, chunks) =>
      sync(() => {
        chat.bodies.set(pair(pair(itemId, key), field.field), { field, chunks })
      }),
    sessionValue: (name) => sync(() => chat.values.get(name) ?? null),
    setSessionValue: (name, value) =>
      sync(() => {
        chat.values.set(name, value)
      }),
    usage: sync(() => chat.usage),
    addUsage: (usage) =>
      sync(() => {
        chat.usage = mergeUsage(chat.usage, usage)
      }),
    sessionState: (key) => sync(() => chat.sessionState.get(key)?.payload),
    saveSessionState: (key, revision, payload) =>
      sync(() => {
        chat.sessionState.set(key, { revision, payload })
      }),
    receipt: (journal) => sync(() => chat.receipts.get(journal) ?? 0),
    setReceipt: (journal, sequence) =>
      sync(() => {
        chat.receipts.set(journal, sequence)
      }),
    attention: sync(() => chat.attention),
    setAttention: (state) =>
      sync(() => {
        chat.attention = state
      }),
    hasQueuedPrompts: Effect.succeed(false),
    harnessId: Effect.succeed(""),
    nextRevision: sync(() => ++chat.revision),
    insertEvent: (row) =>
      sync(() => {
        chat.events.push(row)
      }),
    linkEventItem: (revision, itemId) =>
      sync(() => {
        const index = chat.events.findIndex((event) => event.revision === revision)
        const event = chat.events[index]
        if (event !== undefined) chat.events[index] = { ...event, chat_item_id: itemId }
      }),
    transcriptStateMigrated: Effect.succeed(true),
    onTurnStarted: Effect.void,
    onWorkedDetail: () => Effect.void,
    onTextRewritten: () => Effect.void
  }
}
