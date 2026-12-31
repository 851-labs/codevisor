import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq, sql } from "drizzle-orm"

import { encodeAttention } from "./chat-attention.js"
import { splitBodyKey, splitKey, type ChatUnit } from "./chat-unit.js"
import { appFreeRevision } from "./entry-apps.js"
import { oneOf } from "./sql-tuples.js"

const batchRows = 500

const excluded = (column: string) => sql.raw(`excluded."${column}"`)

const inBatches = <A>(rows: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(rows.length / batchRows) }, (_, index) =>
    rows.slice(index * batchRows, (index + 1) * batchRows)
  )

const deleteRemoved = async (tx: CloudQueries, chatId: string, unit: ChatUnit) => {
  const entry = schema.cloudChatEntry
  for (const batch of inBatches([...unit.deletedEntries].map(splitKey))) {
    await tx
      .delete(entry)
      .where(and(eq(entry.chatId, chatId), oneOf([entry.itemId, entry.entryKey], batch)))
  }
  const head = schema.cloudChatHead
  for (const batch of inBatches([...unit.deletedHeads].map(splitKey))) {
    await tx
      .delete(head)
      .where(and(eq(head.chatId, chatId), oneOf([head.itemId, head.parentId], batch)))
  }
  const chunk = schema.cloudChatTextChunk
  for (const batch of inBatches([...unit.clearedChunks].map(splitKey))) {
    await tx
      .delete(chunk)
      .where(and(eq(chunk.chatId, chatId), oneOf([chunk.itemId, chunk.entryKey], batch)))
  }
  for (const batch of inBatches([...unit.deletedBodies].map(splitBodyKey))) {
    for (const table of [schema.cloudChatBodyChunk, schema.cloudChatBodyField]) {
      await tx
        .delete(table)
        .where(
          and(eq(table.chatId, chatId), oneOf([table.itemId, table.entryKey, table.field], batch))
        )
    }
  }
}

const writeItems = async (tx: CloudQueries, cipher: ChatCipher, chatId: string, unit: ChatUnit) => {
  const rows = await Promise.all(
    [...unit.dirtyItems].flatMap((id) => {
      const item = unit.items.get(id)
      if (item === undefined || item === null) return []
      return [
        cipher.seal(chatAddress(chatId, "item", id), JSON.stringify(item)).then((sealed) => ({
          chatId,
          itemId: id,
          position: item.position,
          role: item.role,
          status: item.status,
          messageId: item.messageId,
          revision: item.revision,
          updatedAt: item.updatedAt,
          sealed
        }))
      ]
    })
  )
  if (rows.length === 0) return
  const item = schema.cloudChatItem
  await tx
    .insert(item)
    .values(rows)
    .onConflictDoUpdate({
      target: [item.chatId, item.itemId],
      set: {
        position: excluded("position"),
        role: excluded("role"),
        status: excluded("status"),
        messageId: excluded("message_id"),
        revision: excluded("revision"),
        updatedAt: excluded("updated_at"),
        sealed: excluded("sealed")
      }
    })
}

const writeParts = async (tx: CloudQueries, cipher: ChatCipher, chatId: string, unit: ChatUnit) => {
  const rows = await Promise.all(
    [...unit.dirtyParts].map(async ([key, text]) => {
      const [itemId, kind] = splitKey(key)
      return {
        chatId,
        itemId,
        kind,
        revision: unit.partRevisions.get(key) ?? 1,
        sealed: await cipher.seal(chatAddress(chatId, "part", itemId, kind), text)
      }
    })
  )
  if (rows.length === 0) return
  const part = schema.cloudChatPart
  await tx
    .insert(part)
    .values(rows)
    .onConflictDoUpdate({
      target: [part.chatId, part.itemId, part.kind],
      set: { revision: excluded("revision"), sealed: excluded("sealed") }
    })
}

const writeRoutes = async (tx: CloudQueries, chatId: string, unit: ChatUnit) => {
  const rows = [...unit.dirtyRoutes].flatMap((routeKey) => {
    const itemId = unit.routes.get(routeKey)
    return typeof itemId === "string" ? [{ chatId, routeKey, itemId }] : []
  })
  if (rows.length === 0) return
  const route = schema.cloudChatRoute
  await tx
    .insert(route)
    .values(rows)
    .onConflictDoUpdate({
      target: [route.chatId, route.routeKey],
      set: { itemId: excluded("item_id") }
    })
}

const writeEntries = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
) => {
  const rows = await Promise.all(
    [...unit.dirtyEntries].flatMap((key) => {
      const entry = unit.entries.get(key)
      if (entry === undefined || entry === null) return []
      return [
        cipher
          .seal(chatAddress(chatId, "entry", entry.itemId, entry.key), entry.payload)
          .then((sealed) => ({
            chatId,
            itemId: entry.itemId,
            entryKey: entry.key,
            position: entry.position,
            revision: entry.revision,
            parentId: entry.parentId,
            category: entry.category,
            phase: entry.phase,
            textLength: entry.textLength,
            appFreeRevision: appFreeRevision(entry),
            sealed
          }))
      ]
    })
  )
  if (rows.length === 0) return
  const entry = schema.cloudChatEntry
  await tx
    .insert(entry)
    .values(rows)
    .onConflictDoUpdate({
      target: [entry.chatId, entry.itemId, entry.entryKey],
      set: {
        position: excluded("position"),
        revision: excluded("revision"),
        parentId: excluded("parent_id"),
        category: excluded("category"),
        phase: excluded("phase"),
        textLength: excluded("text_length"),
        appFreeRevision: excluded("app_free_revision"),
        sealed: excluded("sealed")
      }
    })
}

const writeHeads = async (tx: CloudQueries, chatId: string, unit: ChatUnit) => {
  const rows = [...unit.dirtyHeads].flatMap((key) => {
    const entryKey = unit.heads.get(key)
    const [itemId, parentId] = splitKey(key)
    return typeof entryKey === "string" ? [{ chatId, itemId, parentId, entryKey }] : []
  })
  if (rows.length === 0) return
  const head = schema.cloudChatHead
  await tx
    .insert(head)
    .values(rows)
    .onConflictDoUpdate({
      target: [head.chatId, head.itemId, head.parentId],
      set: { entryKey: excluded("entry_key") }
    })
}

const writeChunks = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
) => {
  const rows = await Promise.all(
    [...unit.pendingChunks].flatMap(([key, chunks]) => {
      const [itemId, entryKey] = splitKey(key)
      return [...chunks.values()].map(async (chunk) => ({
        chatId,
        itemId,
        entryKey,
        position: chunk.position,
        charOffset: chunk.charOffset,
        sealed: await cipher.seal(
          chatAddress(chatId, "chunk", itemId, entryKey, chunk.position),
          chunk.text
        )
      }))
    })
  )
  if (rows.length === 0) return
  const chunk = schema.cloudChatTextChunk
  await tx
    .insert(chunk)
    .values(rows)
    .onConflictDoUpdate({
      target: [chunk.chatId, chunk.itemId, chunk.entryKey, chunk.position],
      set: { charOffset: excluded("char_offset"), sealed: excluded("sealed") }
    })
}

const writeBodies = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
) => {
  const bodies = [...unit.pendingBodies].map(([key, body]) => {
    const [itemId, entryKey, field] = splitBodyKey(key)
    return { address: { chatId, itemId, entryKey, field }, body }
  })
  const fields = bodies.map(({ address, body }) => ({
    ...address,
    revision: body.field.revision,
    encoding: body.field.encoding,
    sizeBytes: body.field.sizeBytes,
    chunkCount: body.chunks.length
  }))
  for (const batch of inBatches(fields)) {
    await tx.insert(schema.cloudChatBodyField).values([...batch])
  }

  const chunks = bodies.flatMap(({ address, body }) =>
    body.chunks.map((text, position) => ({ address: { ...address, position }, text }))
  )
  for (const batch of inBatches(chunks)) {
    const sealed = await Promise.all(
      batch.map(async ({ address, text }) => ({
        ...address,
        sealed: await cipher.seal(
          chatAddress(
            chatId,
            "body",
            address.itemId,
            address.entryKey,
            address.field,
            address.position
          ),
          text
        )
      }))
    )
    await tx.insert(schema.cloudChatBodyChunk).values(sealed)
  }
}

const writeSessionStates = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
) => {
  const rows = await Promise.all(
    [...unit.dirtySessionStates].flatMap((stateKey) => {
      const state = unit.sessionStates.get(stateKey)
      if (state === undefined || state === null) return []
      return [
        cipher
          .seal(chatAddress(chatId, "state", stateKey), state.payload)
          .then((sealed) => ({ chatId, stateKey, revision: state.revision, sealed }))
      ]
    })
  )
  if (rows.length === 0) return
  const state = schema.cloudChatSessionState
  await tx
    .insert(state)
    .values(rows)
    .onConflictDoUpdate({
      target: [state.chatId, state.stateKey],
      set: { revision: excluded("revision"), sealed: excluded("sealed") }
    })
}

const writeEvents = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
) => {
  if (unit.events.length === 0) return
  const rows = await Promise.all(
    unit.events.map(async (event) => ({
      chatId,
      revision: event.revision,
      kind: event.kind,
      createdAt: event.created_at,
      chatItemId: event.chat_item_id,
      sealed: await cipher.seal(
        chatAddress(chatId, "event", event.revision),
        JSON.stringify({ payload: event.payload, serverId: event.server_id })
      )
    }))
  )
  await tx.insert(schema.cloudChatEvent).values(rows)
}

const writeReceipts = async (tx: CloudQueries, chatId: string, unit: ChatUnit) => {
  const rows = [...unit.dirtyReceipts].map((journalId) => ({
    chatId,
    journalId,
    sequence: unit.receipts.get(journalId) ?? 0
  }))
  if (rows.length === 0) return
  const receipt = schema.cloudChatReceipt
  await tx
    .insert(receipt)
    .values(rows)
    .onConflictDoUpdate({
      target: [receipt.chatId, receipt.journalId],
      set: { sequence: sql`greatest(${receipt.sequence}, excluded."sequence")` }
    })
}

const writeChat = async (tx: CloudQueries, cipher: ChatCipher, chatId: string, unit: ChatUnit) => {
  if (!unit.stateDirty && !unit.valuesDirty) return
  let sealedValues: string | undefined
  if (unit.values !== undefined) {
    sealedValues = await cipher.seal(chatAddress(chatId, "values"), JSON.stringify(unit.values))
  }
  await tx
    .update(schema.cloudChat)
    .set({
      revision: unit.revision,
      nextPosition: unit.state.nextPosition,
      currentItemId: unit.state.currentItemId,
      ...encodeAttention(unit.attention),
      ...(sealedValues === undefined ? {} : { sealedValues }),
      updatedAt: Date.now()
    })
    .where(eq(schema.cloudChat.chatId, chatId))
}

export const flushChatUnit = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  unit: ChatUnit
): Promise<void> => {
  if (!unit.pending) return
  unit.noteTouched()
  await deleteRemoved(tx, chatId, unit)
  await writeItems(tx, cipher, chatId, unit)
  await writeParts(tx, cipher, chatId, unit)
  await writeRoutes(tx, chatId, unit)
  await writeEntries(tx, cipher, chatId, unit)
  await writeHeads(tx, chatId, unit)
  await writeChunks(tx, cipher, chatId, unit)
  await writeBodies(tx, cipher, chatId, unit)
  await writeSessionStates(tx, cipher, chatId, unit)
  await writeEvents(tx, cipher, chatId, unit)
  await writeReceipts(tx, chatId, unit)
  await writeChat(tx, cipher, chatId, unit)
  unit.flushed()
}
