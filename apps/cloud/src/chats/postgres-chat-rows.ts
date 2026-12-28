import { RunnerChatStartCommand, SessionSummary } from "@codevisor/api"
import type {
  ChatEntryRow,
  ChatItemRow,
  ChatRows,
  ChatTextChunk,
  ChatUsage
} from "@codevisor/chat-store"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, desc, eq, like } from "drizzle-orm"
import { Effect, Schema } from "effect"

import { decodeAttention } from "./chat-attention.js"
import { flushChatUnit } from "./chat-flush.js"
import { ChatUnit, pairKey, type ChatValues } from "./chat-unit.js"
import { chatQueries } from "./postgres-chat-queries.js"

export interface ChatRecord {
  readonly chatId: string
  readonly revision: number
  readonly nextPosition: number
  readonly currentItemId: string | null
  readonly sealedValues: string | null
  readonly harnessId: string | null
  readonly attention: string | null
}

export interface PostgresChatRows extends ChatRows {
  readonly archived: Effect.Effect<boolean>
  readonly archive: (session: SessionSummary) => Effect.Effect<void>
  readonly runnerStart: Effect.Effect<ChatValues["runnerStart"]>
  readonly flush: Effect.Effect<void>
  readonly touchedItems: () => ReadonlyArray<string>
  readonly revision: () => number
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
  session: Schema.optionalKey(SessionSummary),
  titleIsUserSet: Schema.optionalKey(Schema.Boolean),
  runnerStart: Schema.optionalKey(RunnerChatStartCommand),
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

export const initialChatValues = (runnerStart: typeof RunnerChatStartCommand.Type): ChatValues => ({
  runnerStart,
  values: {},
  usage: noUsage
})

export const postgresChatRows = (
  tx: CloudQueries,
  cipher: ChatCipher,
  record: ChatRecord
): PostgresChatRows => {
  const { chatId } = record
  const unit = new ChatUnit(
    { nextPosition: record.nextPosition, currentItemId: record.currentItemId },
    record.revision,
    decodeAttention(record.attention)
  )
  const flush = async () => {
    const id = unit.state.currentItemId
    if (id !== null && unit.dirtyItems.has(id)) {
      const item = unit.items.get(id)
      const start =
        item?.status === "streaming"
          ? (item.planResumedAt ?? item.planProposedAt ?? item.startedAt)
          : null
      const current = await values()
      if (current.values.workingStartedAt !== start) {
        unit.values = { ...current, values: { ...current.values, workingStartedAt: start } }
        unit.valuesDirty = true
      }
    }
    await flushChatUnit(tx, cipher, chatId, unit)
  }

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
    ...chatQueries(tx, chatId, { entryFrom, chunkFrom, flushed }),
    touchedItems: () => [...unit.touched].filter((id) => id.length > 0),
    revision: () => unit.revision,
    usage: io(async () => (await values()).usage),
    archived: io(async () => (await values()).session?.isArchived === true),
    archive: (session) =>
      io(async () => {
        const current = await values()
        unit.values = {
          ...current,
          session: { ...session, isArchived: true, archivedAt: new Date().toISOString() },
          values: { ...current.values, pendingQuestion: null, workingStartedAt: null }
        }
        unit.valuesDirty = true
      }),
    runnerStart: io(async () => (await values()).runnerStart),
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
    part: (itemId, kind) =>
      flushed(async () => {
        const pending = unit.dirtyParts.get(pairKey(itemId, kind))
        if (pending !== undefined) return pending
        const part = schema.cloudChatPart
        const [row] = await tx
          .select({ sealed: part.sealed })
          .from(part)
          .where(and(eq(part.chatId, chatId), eq(part.itemId, itemId), eq(part.kind, kind)))
        if (row === undefined) return undefined
        return cipher.open(chatAddress(chatId, "part", itemId, kind), row.sealed)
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
    attention: Effect.sync(() => unit.attention.state),
    setAttention: (state, held) =>
      Effect.sync(() => {
        unit.attention = { state, held }
        unit.stateDirty = true
      }),
    hasQueuedPrompts: io(async () => {
      const prompt = schema.cloudChatPrompt
      const [row] = await tx
        .select({ promptId: prompt.promptId })
        .from(prompt)
        .where(and(eq(prompt.chatId, chatId), eq(prompt.state, "pending")))
        .limit(1)
      return row !== undefined
    }),
    harnessId: Effect.succeed(record.harnessId ?? ""),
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
