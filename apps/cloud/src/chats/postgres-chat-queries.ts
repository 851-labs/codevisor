import type { ChatEntryRow, ChatRows, ChatTextChunk } from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, desc, eq, gte } from "drizzle-orm"
import type { Effect } from "effect"

export interface QueryHelpers {
  readonly entryFrom: (row: typeof schema.cloudChatEntry.$inferSelect) => Promise<ChatEntryRow>
  readonly chunkFrom: (
    itemId: string,
    key: string,
    row: { position: number; charOffset: number; sealed: string }
  ) => Promise<ChatTextChunk>
  readonly flushed: <A>(work: () => Promise<A>) => Effect.Effect<A>
}

export const chatQueries = (
  tx: CloudQueries,
  chatId: string,
  { entryFrom, chunkFrom, flushed }: QueryHelpers
): Pick<
  ChatRows,
  | "latestStreamingAssistant"
  | "recentItemIds"
  | "userItemForMessage"
  | "latestTextEntryKey"
  | "textEntries"
  | "entriesInCategory"
  | "entryCount"
  | "firstEntryKey"
  | "appToolEntries"
  | "textChunks"
  | "bodyFields"
> => ({
  recentItemIds: (limit) =>
    flushed(async () => {
      const item = schema.cloudChatItem
      const rows = await tx
        .select({ itemId: item.itemId })
        .from(item)
        .where(eq(item.chatId, chatId))
        .orderBy(desc(item.position))
        .limit(limit)
      return rows.map((row) => row.itemId)
    }),
  latestStreamingAssistant: flushed(async () => {
    const item = schema.cloudChatItem
    const [row] = await tx
      .select({ itemId: item.itemId })
      .from(item)
      .where(and(eq(item.chatId, chatId), eq(item.role, "assistant"), eq(item.status, "streaming")))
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
  entriesInCategory: (itemId, category) =>
    flushed(async () => {
      const entry = schema.cloudChatEntry
      const rows = await tx
        .select()
        .from(entry)
        .where(
          and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.category, category))
        )
        .orderBy(asc(entry.position))
      return Promise.all(rows.map(entryFrom))
    }),
  entryCount: (itemId) =>
    flushed(async () => {
      const entry = schema.cloudChatEntry
      return tx.$count(entry, and(eq(entry.chatId, chatId), eq(entry.itemId, itemId)))
    }),
  firstEntryKey: (itemId, category) =>
    flushed(async () => {
      const entry = schema.cloudChatEntry
      const [row] = await tx
        .select({ entryKey: entry.entryKey })
        .from(entry)
        .where(
          and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.category, category))
        )
        .orderBy(asc(entry.position))
        .limit(1)
      return row?.entryKey
    }),
  appToolEntries: (itemId) =>
    flushed(async () => {
      const entry = schema.cloudChatEntry
      const rows = await tx
        .select()
        .from(entry)
        .where(and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.category, "tool")))
        .orderBy(asc(entry.position))
      return Promise.all(rows.map(entryFrom))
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
    })
})
