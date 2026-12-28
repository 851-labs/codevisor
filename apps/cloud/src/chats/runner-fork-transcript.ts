import { TranscriptItem } from "@codevisor/api"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import {
  cloudChatBodyChunk as bodyChunk,
  cloudChatBodyField as field,
  cloudChatEntry as entry,
  cloudChatHead as head,
  cloudChatItem as item,
  cloudChatPart as part,
  cloudChatTextChunk as chunk
} from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Schema } from "effect"

import type { LoadedSession } from "./machine-session.js"
import { isItemRow } from "./postgres-chat-rows.js"

export const copyForkTranscript = async (
  tx: CloudQueries,
  source: LoadedSession,
  chatId: string
) => {
  const copy = new TranscriptCopy(source.cipher, chatId)
  const from = source.chat.chatId
  await copyBatches(
    tx.select().from(item).where(eq(item.chatId, from)).orderBy(item.itemId),
    (row) => copy.item(row),
    (rows) => tx.insert(item).values(rows)
  )
  await copyParts(tx, from, copy)
  await copyEntries(tx, from, copy)
  await copyBodies(tx, from, copy)
}

const copyParts = async (tx: CloudQueries, from: string, copy: TranscriptCopy) => {
  await copyBatches(
    tx.select().from(part).where(eq(part.chatId, from)).orderBy(part.itemId, part.kind),
    (row) => copy.sealed(row, "part", row.kind),
    (rows) => tx.insert(part).values(rows)
  )
}

const copyEntries = async (tx: CloudQueries, from: string, copy: TranscriptCopy) => {
  await copyBatches(
    tx.select().from(entry).where(eq(entry.chatId, from)).orderBy(entry.itemId, entry.entryKey),
    (row) => copy.sealed(row, "entry", row.entryKey),
    (rows) => tx.insert(entry).values(rows)
  )
  await copyBatches(
    tx.select().from(head).where(eq(head.chatId, from)).orderBy(head.itemId, head.parentId),
    (row) => copy.child(row),
    (rows) => tx.insert(head).values(rows)
  )
  await copyBatches(
    tx
      .select()
      .from(chunk)
      .where(eq(chunk.chatId, from))
      .orderBy(chunk.itemId, chunk.entryKey, chunk.position),
    (row) => copy.sealed(row, "chunk", row.entryKey, row.position),
    (rows) => tx.insert(chunk).values(rows)
  )
}

const copyBodies = async (tx: CloudQueries, from: string, copy: TranscriptCopy) => {
  await copyBatches(
    tx
      .select()
      .from(field)
      .where(eq(field.chatId, from))
      .orderBy(field.itemId, field.entryKey, field.field),
    (row) => copy.child(row),
    (rows) => tx.insert(field).values(rows)
  )
  await copyBatches(
    tx
      .select()
      .from(bodyChunk)
      .where(eq(bodyChunk.chatId, from))
      .orderBy(bodyChunk.itemId, bodyChunk.entryKey, bodyChunk.field, bodyChunk.position),
    (row) => copy.sealed(row, "body", row.entryKey, row.field, row.position),
    (rows) => tx.insert(bodyChunk).values(rows)
  )
}

const batchSize = 128

interface OrderedRows<Row> {
  limit(size: number): { offset(start: number): Promise<Row[]> }
}

const copyBatches = async <Row>(
  query: OrderedRows<Row>,
  copy: (row: Row) => Row | Promise<Row>,
  insert: (rows: Row[]) => Promise<unknown>
) => {
  const page = query.limit(batchSize)
  for (let offset = 0; ; offset += batchSize) {
    const rows = await page.offset(offset)
    if (!rows.length) return

    await insert(await Promise.all(rows.map(copy)))
    if (rows.length < batchSize) return
  }
}

interface ItemRef {
  readonly chatId: string
  readonly itemId: string
}

const decodeRendered = Schema.decodeUnknownSync(TranscriptItem)

class TranscriptCopy {
  private readonly ids = new Map<string, string>()

  constructor(
    private readonly cipher: ChatCipher,
    private readonly chatId: string
  ) {}

  async item(row: typeof item.$inferSelect) {
    const itemId = crypto.randomUUID()
    this.ids.set(row.itemId, itemId)

    const raw = await this.cipher.open(chatAddress(row.chatId, "item", row.itemId), row.sealed)
    const stored: unknown = JSON.parse(raw)
    if (!isItemRow(stored)) throw new Error("Invalid transcript item")

    const sealed = await this.cipher.seal(
      chatAddress(this.chatId, "item", itemId),
      JSON.stringify({ ...stored, id: itemId })
    )
    const rendered = await this.rendered(row, itemId)
    return { ...row, chatId: this.chatId, itemId, sealed, rendered }
  }

  child<Row extends ItemRef>(row: Row): Row {
    const itemId = this.ids.get(row.itemId)
    if (!itemId) throw new Error("Missing transcript item")
    return { ...row, chatId: this.chatId, itemId }
  }

  async sealed<Row extends ItemRef & { sealed: string }>(
    row: Row,
    kind: string,
    ...parts: Array<string | number>
  ): Promise<Row> {
    const target = this.child(row)
    const raw = await this.cipher.open(
      chatAddress(row.chatId, kind, row.itemId, ...parts),
      row.sealed
    )
    const sealed = await this.cipher.seal(
      chatAddress(this.chatId, kind, target.itemId, ...parts),
      raw
    )
    return { ...target, sealed }
  }

  private async rendered(row: typeof item.$inferSelect, itemId: string) {
    if (row.rendered === null) return null
    const address = chatAddress(row.chatId, "rendered", row.itemId)
    const source = decodeRendered(JSON.parse(await this.cipher.open(address, row.rendered)))
    const target: TranscriptItem = {
      ...source,
      id: itemId,
      sessionId: this.chatId,
      textResource: source.textResource && { ...source.textResource, itemId },
      planResource: source.planResource && { ...source.planResource, itemId }
    }
    return this.cipher.seal(chatAddress(this.chatId, "rendered", itemId), JSON.stringify(target))
  }
}
