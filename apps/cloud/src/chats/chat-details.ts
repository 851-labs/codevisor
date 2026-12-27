import type { TranscriptBodyResource, TranscriptItemDetails } from "@codevisor/api"
import {
  detailPage,
  detailPageLimit,
  detailPreviewLimit,
  detailWindow,
  renderDetailEntry,
  textPrefix,
  textResourceForEntry,
  transcriptDetailCursor,
  transcriptTextBlockSize,
  type DetailCursor,
  type DetailEntry
} from "@codevisor/chat-store"
import { chatAddress } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import {
  cloudChatBodyField as body,
  cloudChatEntry as entry,
  cloudChatItem as item,
  cloudChatTextChunk as chunk
} from "@codevisor/cloud-db/schema"
import { and, asc, desc, eq, inArray, lt, max, sql } from "drizzle-orm"

import { SandboxFailure } from "../sandboxes/errors.js"
import type { LoadedSession } from "./machine-session.js"

type StoredEntry = typeof entry.$inferSelect
type Field = TranscriptBodyResource["fields"][number]
interface DetailRead {
  readonly db: CloudQueries
  readonly chatId: string
  readonly itemId: string
  readonly cipher: LoadedSession["cipher"]
}

export const sessionDetails = async (
  db: CloudQueries,
  { chat, cipher }: LoadedSession,
  itemId: string,
  after?: string
): Promise<TranscriptItemDetails> => {
  const cursor = transcriptDetailCursor(after)
  if (!cursor) throw new SandboxFailure(400, "Invalid transcript detail cursor")
  const read = { db, chatId: chat.chatId, itemId, cipher }
  const revision = await itemRevision(read)
  if (revision === undefined) throw new SandboxFailure(404, `Transcript item not found: ${itemId}`)

  const rows = await pageEntries(read, cursor)
  const entries = await renderEntries(read, rows)
  const window = detailWindow(entries, cursor)
  const parents = await parentEntries(read, window.parentKeys)
  let opposite = false
  if (after && after !== "latest" && window.opposite) {
    opposite = await hasEntryBeyond(read, window.opposite)
  }
  return {
    itemId,
    revision,
    eventCursor: chat.revision,
    ...detailPage(window, parents, opposite)
  }
}

const itemRevision = async ({ db, chatId, itemId }: DetailRead) => {
  const [row] = await db
    .select({ revision: item.revision })
    .from(item)
    .where(and(eq(item.chatId, chatId), eq(item.itemId, itemId)))
  return row?.revision
}

const inItem = ({ chatId, itemId }: DetailRead) =>
  and(eq(entry.chatId, chatId), eq(entry.itemId, itemId))

const beyond = (cursor: DetailCursor) => {
  const operator = cursor.reverse ? sql`<` : sql`>`
  return sql`(${entry.position}, ${entry.entryKey}) ${operator} (${cursor.position}::bigint, ${cursor.key})`
}

const pageEntries = (read: DetailRead, cursor: DetailCursor) => {
  const order = cursor.reverse ? desc : asc
  return read.db
    .select()
    .from(entry)
    .where(and(inItem(read), beyond(cursor)))
    .orderBy(order(entry.position), order(entry.entryKey))
    .limit(detailPageLimit + 1)
}

const hasEntryBeyond = async (read: DetailRead, cursor: DetailCursor) => {
  const [row] = await read.db
    .select({ key: entry.entryKey })
    .from(entry)
    .where(and(inItem(read), beyond(cursor)))
    .limit(1)
  return row !== undefined
}

const parentEntries = async (read: DetailRead, keys: string[]) => {
  if (keys.length === 0) return []
  const rows = await read.db
    .select()
    .from(entry)
    .where(and(inItem(read), inArray(entry.entryKey, keys), eq(entry.category, "tool")))
  const parents = await renderEntries(read, rows)
  const byKey = new Map(parents.map((parent) => [parent.key, parent]))
  return keys.flatMap((key) => byKey.get(key) ?? [])
}

const renderEntries = async (read: DetailRead, rows: StoredEntry[]): Promise<DetailEntry[]> => {
  if (!rows.length) return []
  const { chatId, itemId, cipher } = read
  const fields = await bodyFields(
    read,
    rows.map((row) => row.entryKey)
  )
  const text = await textPreviews(
    read,
    rows.filter(hasText).map((row) => row.entryKey)
  )
  return Promise.all(
    rows.map(async (row) => {
      const key = row.entryKey
      const payload = await cipher.open(chatAddress(chatId, "entry", itemId, key), row.sealed)
      const stored = { ...row, key, payload }
      const metadata = fields.get(key)
      const resource = metadata && { itemId, entryKey: key, fields: metadata }
      if (!hasText(row)) return renderDetailEntry(itemId, stored, { resource })
      const preview = text.get(key)
      return renderDetailEntry(itemId, stored, {
        resource,
        text: textPrefix(preview?.text ?? "", detailPreviewLimit),
        textResource: textResourceForEntry(itemId, key, stored, preview?.pageCount ?? 0)
      })
    })
  )
}

const hasText = (row: StoredEntry) => row.category === "text" || row.category === "plan"

const bodyFields = async ({ db, chatId, itemId }: DetailRead, keys: string[]) => {
  const rows = await db
    .select()
    .from(body)
    .where(and(eq(body.chatId, chatId), eq(body.itemId, itemId), inArray(body.entryKey, keys)))
    .orderBy(asc(body.field))
  const fields = new Map<string, Field[]>()
  for (const row of rows) {
    const list = fields.get(row.entryKey) ?? []
    list.push({
      name: row.field,
      encoding: row.encoding === "json" ? "json" : "text",
      revision: row.revision,
      sizeBytes: row.sizeBytes,
      pageCount: row.chunkCount
    })
    fields.set(row.entryKey, list)
  }
  return fields
}

const previewChunks = Math.ceil(detailPreviewLimit / (transcriptTextBlockSize - 1))

const textPreviews = async ({ db, chatId, itemId, cipher }: DetailRead, keys: string[]) => {
  const previews = new Map<string, { text: string; pageCount: number }>()
  if (!keys.length) return previews
  const matches = and(
    eq(chunk.chatId, chatId),
    eq(chunk.itemId, itemId),
    inArray(chunk.entryKey, keys)
  )
  const counts = await db
    .select({ key: chunk.entryKey, last: max(chunk.position) })
    .from(chunk)
    .where(matches)
    .groupBy(chunk.entryKey)
  for (const { key, last } of counts) previews.set(key, { text: "", pageCount: Number(last) + 1 })
  const blocks = await db
    .select()
    .from(chunk)
    .where(and(matches, lt(chunk.position, previewChunks)))
    .orderBy(asc(chunk.position))
  const texts = await Promise.all(
    blocks.map((row) =>
      cipher.open(chatAddress(chatId, "chunk", itemId, row.entryKey, row.position), row.sealed)
    )
  )
  for (const [index, block] of blocks.entries()) previews.get(block.entryKey)!.text += texts[index]
  return previews
}
