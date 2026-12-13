import type {
  ChatEntryRow,
  ChatItemRow,
  ChatRows,
  ChatTextChunk,
  ChatUsage
} from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, desc, eq, gte, like } from "drizzle-orm"
import { Effect, Schema } from "effect"

import type { ChatCipher } from "./chat-cipher.js"
import { chatAddress, flushChatUnit } from "./chat-flush.js"
import { ChatUnit, pairKey, type ChatValues } from "./chat-unit.js"

export interface ChatRecord {
  readonly chatId: string
  readonly revision: number
  readonly nextPosition: number
  readonly currentItemId: string | null
  readonly sealedValues: string | null
}

export interface PostgresChatRows extends ChatRows {
  readonly flush: Effect.Effect<void>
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

const bodyKey = (itemId: string, entryKey: string, field: string) =>
  pairKey(`${itemId}\u0001${entryKey}`, field)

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

export const isItemRow = (value: unknown): value is ChatItemRow =>
  typeof value === "object" && value !== null && "id" in value && "position" in value

const io = <A>(work: () => Promise<A>) => Effect.promise(work)

const nullableNumber = Schema.NullOr(Schema.Number)

const StoredValues = Schema.Struct({
  values: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  usage: Schema.Struct({
    used: nullableNumber,
    size: nullableNumber,
    inputTokens: nullableNumber,
    cachedInputTokens: nullableNumber,
    outputTokens: nullableNumber,
    reasoningOutputTokens: nullableNumber,
    totalTokens: nullableNumber,
    costAmount: nullableNumber,
    costCurrency: Schema.NullOr(Schema.String),
    costKind: Schema.NullOr(Schema.String)
  })
})

export const decodeChatValues = (raw: string): ChatValues =>
  Schema.decodeUnknownSync(StoredValues)(JSON.parse(raw))

export const postgresChatRows = (
  tx: CloudQueries,
  cipher: ChatCipher,
  record: ChatRecord
): PostgresChatRows => {
  const { chatId } = record
  const unit = new ChatUnit(
    { nextPosition: record.nextPosition, currentItemId: record.currentItemId },
    record.revision
  )
  const flush = () => flushChatUnit(tx, cipher, chatId, unit)

  const values = async (): Promise<ChatValues> => {
    if (unit.values !== undefined) return unit.values
    let loaded: ChatValues = { values: {}, usage: noUsage }
    if (record.sealedValues !== null) {
      loaded = decodeChatValues(
        await cipher.open(chatAddress(chatId, "values"), record.sealedValues)
      )
    }
    unit.values = loaded
    return loaded
  }

  const loadItem = async (id: string): Promise<ChatItemRow | undefined> => {
    if (!unit.items.has(id)) {
      const item = schema.cloudChatItem
      const [row] = await tx
        .select({ sealed: item.sealed })
        .from(item)
        .where(and(eq(item.chatId, chatId), eq(item.itemId, id)))
      let parsed: unknown = null
      if (row !== undefined) {
        parsed = JSON.parse(await cipher.open(chatAddress(chatId, "item", id), row.sealed))
      }
      unit.items.set(id, isItemRow(parsed) ? parsed : null)
    }
    return unit.items.get(id) ?? undefined
  }

  const entryFrom = async (
    row: typeof schema.cloudChatEntry.$inferSelect
  ): Promise<ChatEntryRow> => ({
    itemId: row.itemId,
    key: row.entryKey,
    position: row.position,
    revision: row.revision,
    parentId: row.parentId,
    category: row.category,
    phase: row.phase,
    textLength: row.textLength,
    payload: await cipher.open(chatAddress(chatId, "entry", row.itemId, row.entryKey), row.sealed)
  })

  const loadEntry = async (itemId: string, key: string): Promise<ChatEntryRow | undefined> => {
    const address = pairKey(itemId, key)
    if (!unit.entries.has(address)) {
      const entry = schema.cloudChatEntry
      const [row] = await tx
        .select()
        .from(entry)
        .where(and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.entryKey, key)))
      unit.entries.set(address, null)
      if (row !== undefined) unit.entries.set(address, await entryFrom(row))
    }
    return unit.entries.get(address) ?? undefined
  }

  const chunkFrom = async (
    itemId: string,
    key: string,
    row: { position: number; charOffset: number; sealed: string }
  ): Promise<ChatTextChunk> => ({
    position: row.position,
    charOffset: row.charOffset,
    text: await cipher.open(chatAddress(chatId, "chunk", itemId, key, row.position), row.sealed)
  })

  const loadLastChunk = async (itemId: string, key: string) => {
    const address = pairKey(itemId, key)
    if (!unit.lastChunks.has(address)) {
      const chunk = schema.cloudChatTextChunk
      const [row] = await tx
        .select()
        .from(chunk)
        .where(and(eq(chunk.chatId, chatId), eq(chunk.itemId, itemId), eq(chunk.entryKey, key)))
        .orderBy(desc(chunk.position))
        .limit(1)
      unit.lastChunks.set(address, null)
      if (row !== undefined) unit.lastChunks.set(address, await chunkFrom(itemId, key, row))
    }
    return unit.lastChunks.get(address) ?? undefined
  }

  const cached = <A>(map: Map<string, A | null>, key: string, load: () => Promise<A | undefined>) =>
    io(async () => {
      if (!map.has(key)) map.set(key, (await load()) ?? null)
      return map.get(key) ?? undefined
    })

  const flushed = <A>(work: () => Promise<A>) =>
    io(async () => {
      await flush()
      return work()
    })

  return {
    chatId,
    flush: io(flush),
    chatState: Effect.sync(() => unit.state),
    setChatState: (state) =>
      Effect.sync(() => {
        unit.state = state
        unit.stateDirty = true
      }),
    item: (id) => io(() => loadItem(id)),
    insertItem: (row) =>
      io(async () => {
        if ((await loadItem(row.id)) !== undefined) return false
        unit.items.set(row.id, row)
        unit.dirtyItems.add(row.id)
        return true
      }),
    putItem: (row) =>
      io(async () => {
        if ((await loadItem(row.id)) === undefined) return
        unit.items.set(row.id, row)
        unit.dirtyItems.add(row.id)
      }),
    latestStreamingAssistant: flushed(async () => {
      const item = schema.cloudChatItem
      const [row] = await tx
        .select({ itemId: item.itemId })
        .from(item)
        .where(
          and(eq(item.chatId, chatId), eq(item.role, "assistant"), eq(item.status, "streaming"))
        )
        .orderBy(desc(item.position))
        .limit(1)
      return row?.itemId
    }),
    userItemForMessage: (messageId) =>
      flushed(async () => {
        const item = schema.cloudChatItem
        const [row] = await tx
          .select({ itemId: item.itemId })
          .from(item)
          .where(and(eq(item.chatId, chatId), eq(item.role, "user"), eq(item.messageId, messageId)))
          .limit(1)
        return row?.itemId
      }),
    putPart: (itemId, kind, text) =>
      io(async () => {
        const key = pairKey(itemId, kind)
        if (!unit.partRevisions.has(key)) {
          const part = schema.cloudChatPart
          const [row] = await tx
            .select({ revision: part.revision })
            .from(part)
            .where(and(eq(part.chatId, chatId), eq(part.itemId, itemId), eq(part.kind, kind)))
          unit.partRevisions.set(key, row?.revision ?? 0)
        }
        unit.partRevisions.set(key, (unit.partRevisions.get(key) ?? 0) + 1)
        unit.dirtyParts.set(key, text)
      }),
    route: (key) =>
      cached(unit.routes, key, async () => {
        const route = schema.cloudChatRoute
        const [row] = await tx
          .select({ itemId: route.itemId })
          .from(route)
          .where(and(eq(route.chatId, chatId), eq(route.routeKey, key)))
        return row?.itemId
      }),
    setRoute: (key, itemId) =>
      Effect.sync(() => {
        unit.routes.set(key, itemId)
        unit.dirtyRoutes.add(key)
      }),
    moveTurnRoutes: (from, to) =>
      flushed(async () => {
        const route = schema.cloudChatRoute
        const moved = await tx
          .update(route)
          .set({ itemId: to })
          .where(
            and(eq(route.chatId, chatId), eq(route.itemId, from), like(route.routeKey, "turn:%"))
          )
          .returning({ routeKey: route.routeKey })
        for (const { routeKey } of moved) unit.routes.set(routeKey, to)
      }),
    entry: (itemId, key) => io(() => loadEntry(itemId, key)),
    insertEntry: (row) =>
      io(async () => {
        if ((await loadEntry(row.itemId, row.key)) !== undefined) return false
        const address = pairKey(row.itemId, row.key)
        unit.entries.set(address, row)
        unit.dirtyEntries.add(address)
        unit.deletedEntries.delete(address)
        return true
      }),
    putEntry: (row) =>
      Effect.sync(() => {
        const address = pairKey(row.itemId, row.key)
        unit.entries.set(address, row)
        unit.dirtyEntries.add(address)
      }),
    deleteEntry: (itemId, key) =>
      Effect.sync(() => {
        const address = pairKey(itemId, key)
        unit.entries.set(address, null)
        unit.dirtyEntries.delete(address)
        unit.deletedEntries.add(address)
      }),
    latestTextEntryKey: (itemId, parentId) =>
      flushed(async () => {
        const entry = schema.cloudChatEntry
        const [row] = await tx
          .select({ entryKey: entry.entryKey })
          .from(entry)
          .where(
            and(
              eq(entry.chatId, chatId),
              eq(entry.itemId, itemId),
              eq(entry.parentId, parentId),
              eq(entry.category, "text")
            )
          )
          .orderBy(desc(entry.position))
          .limit(1)
        return row?.entryKey
      }),
    textEntries: (itemId, parentId) =>
      flushed(async () => {
        const entry = schema.cloudChatEntry
        const rows = await tx
          .select()
          .from(entry)
          .where(
            and(
              eq(entry.chatId, chatId),
              eq(entry.itemId, itemId),
              eq(entry.parentId, parentId),
              eq(entry.category, "text")
            )
          )
        return Promise.all(rows.map(entryFrom))
      }),
    head: (itemId, parentId) =>
      cached(unit.heads, pairKey(itemId, parentId), async () => {
        const head = schema.cloudChatHead
        const [row] = await tx
          .select({ entryKey: head.entryKey })
          .from(head)
          .where(and(eq(head.chatId, chatId), eq(head.itemId, itemId), eq(head.parentId, parentId)))
        return row?.entryKey
      }),
    setHead: (itemId, parentId, key) =>
      Effect.sync(() => {
        const address = pairKey(itemId, parentId)
        unit.heads.set(address, key)
        unit.dirtyHeads.add(address)
        unit.deletedHeads.delete(address)
      }),
    deleteHead: (itemId, parentId) =>
      io(async () => {
        const address = pairKey(itemId, parentId)
        if (!unit.heads.has(address) || unit.heads.get(address) !== null) {
          unit.heads.set(address, null)
          unit.dirtyHeads.delete(address)
          unit.deletedHeads.add(address)
        }
      }),
    lastTextChunk: (itemId, key) => io(() => loadLastChunk(itemId, key)),
    putTextChunk: (itemId, key, chunk) =>
      io(async () => {
        const address = pairKey(itemId, key)
        const last = await loadLastChunk(itemId, key)
        const pending = unit.pendingChunks.get(address) ?? new Map<number, ChatTextChunk>()
        pending.set(chunk.position, chunk)
        unit.pendingChunks.set(address, pending)
        if (last === undefined || chunk.position >= last.position) {
          unit.lastChunks.set(address, chunk)
        }
      }),
    deleteTextChunks: (itemId, key) =>
      Effect.sync(() => {
        const address = pairKey(itemId, key)
        unit.pendingChunks.delete(address)
        unit.clearedChunks.add(address)
        unit.lastChunks.set(address, null)
      }),
    textChunks: (itemId, key, from, limit) =>
      flushed(async () => {
        const chunk = schema.cloudChatTextChunk
        const rows = await tx
          .select()
          .from(chunk)
          .where(
            and(
              eq(chunk.chatId, chatId),
              eq(chunk.itemId, itemId),
              eq(chunk.entryKey, key),
              gte(chunk.position, from)
            )
          )
          .orderBy(asc(chunk.position))
          .limit(limit)
        return Promise.all(rows.map((row) => chunkFrom(itemId, key, row)))
      }),
    bodyFields: (itemId, key) =>
      flushed(async () => {
        const body = schema.cloudChatBodyField
        const rows = await tx
          .select()
          .from(body)
          .where(and(eq(body.chatId, chatId), eq(body.itemId, itemId), eq(body.entryKey, key)))
          .orderBy(asc(body.field))
        return rows.map((row) => ({
          field: row.field,
          revision: row.revision,
          encoding: row.encoding === "json" ? ("json" as const) : ("text" as const),
          sizeBytes: row.sizeBytes
        }))
      }),
    deleteBodyField: (itemId, key, field) =>
      Effect.sync(() => {
        const address = bodyKey(itemId, key, field)
        unit.pendingBodies.delete(address)
        unit.deletedBodies.add(address)
      }),
    putBodyField: (itemId, key, field, chunks) =>
      Effect.sync(() => {
        unit.pendingBodies.set(bodyKey(itemId, key, field.field), { field, chunks })
      }),
    sessionValue: (name) => io(async () => (await values()).values[name] ?? null),
    setSessionValue: (name, value) =>
      io(async () => {
        const current = await values()
        unit.values = { ...current, values: { ...current.values, [name]: value } }
        unit.valuesDirty = true
      }),
    addUsage: (usage) =>
      io(async () => {
        const current = await values()
        unit.values = { ...current, usage: mergeUsage(current.usage, usage) }
        unit.valuesDirty = true
      }),
    sessionState: (key) =>
      io(async () => {
        if (!unit.sessionStates.has(key)) {
          const state = schema.cloudChatSessionState
          const [row] = await tx
            .select()
            .from(state)
            .where(and(eq(state.chatId, chatId), eq(state.stateKey, key)))
          unit.sessionStates.set(key, null)
          if (row !== undefined) {
            unit.sessionStates.set(key, {
              revision: row.revision,
              payload: await cipher.open(chatAddress(chatId, "state", key), row.sealed)
            })
          }
        }
        return unit.sessionStates.get(key)?.payload
      }),
    saveSessionState: (key, revision, payload) =>
      Effect.sync(() => {
        unit.sessionStates.set(key, { revision, payload })
        unit.dirtySessionStates.add(key)
      }),
    receipt: (journal) =>
      io(async () => {
        if (!unit.receipts.has(journal)) {
          const receipt = schema.cloudChatReceipt
          const [row] = await tx
            .select({ sequence: receipt.sequence })
            .from(receipt)
            .where(and(eq(receipt.chatId, chatId), eq(receipt.journalId, journal)))
          unit.receipts.set(journal, row?.sequence ?? 0)
        }
        return unit.receipts.get(journal) ?? 0
      }),
    setReceipt: (journal, sequence) =>
      Effect.sync(() => {
        unit.receipts.set(journal, Math.max(unit.receipts.get(journal) ?? 0, sequence))
        unit.dirtyReceipts.add(journal)
      }),
    nextRevision: Effect.sync(() => {
      unit.revision += 1
      unit.stateDirty = true
      return unit.revision
    }),
    insertEvent: (row) =>
      Effect.sync(() => {
        unit.events.push(row)
      }),
    linkEventItem: (revision, itemId) =>
      io(async () => {
        const index = unit.events.findIndex((event) => event.revision === revision)
        const pending = unit.events[index]
        if (pending !== undefined) {
          unit.events[index] = { ...pending, chat_item_id: itemId }
          return
        }
        const event = schema.cloudChatEvent
        await tx
          .update(event)
          .set({ chatItemId: itemId })
          .where(and(eq(event.chatId, chatId), eq(event.revision, revision)))
      }),
    transcriptStateMigrated: Effect.succeed(true),
    onTurnStarted: Effect.void,
    onWorkedDetail: () => Effect.void,
    onTextRewritten: () => Effect.void
  }
}
