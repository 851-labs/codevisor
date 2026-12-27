import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { getTableName, sql } from "drizzle-orm"
import { getTableConfig } from "drizzle-orm/pg-core"
import { z } from "zod"

const tables = [
  schema.cloudChatItem,
  schema.cloudChatPart,
  schema.cloudChatRoute,
  schema.cloudChatEntry,
  schema.cloudChatHead,
  schema.cloudChatTextChunk,
  schema.cloudChatBodyField,
  schema.cloudChatBodyChunk,
  schema.cloudChatSessionState,
  schema.cloudChatEvent,
  schema.cloudChatPrompt,
  schema.cloudChatReceipt
]

const pageBytes = 4 * 1024 * 1024
const code = new TextEncoder()
const page = z.object({ table: z.string(), keys: z.array(z.string()), count: z.number().int() })
export const transcriptIndex = z.object({
  format: z.literal(1),
  chatId: z.string(),
  version: z.number().int(),
  header: z.array(z.string()),
  tables: z.array(page)
})

type StorePage = (bytes: Uint8Array) => Promise<string>
type LoadPage = (key: string) => Promise<Uint8Array>
type Chat = typeof schema.cloudChat.$inferSelect

const writer = (store: StorePage) => {
  const keys: string[] = []
  let bytes: Uint8Array | undefined
  let length = 0
  const flush = async () => {
    if (!length || !bytes) return
    keys.push(await store(bytes.subarray(0, length)))
    length = 0
  }
  return {
    append: async (text: string) => {
      bytes ??= new Uint8Array(pageBytes)
      const row = code.encode(text + "\n")
      for (let offset = 0; offset < row.length;) {
        const take = Math.min(pageBytes - length, row.length - offset)
        bytes.set(row.subarray(offset, offset + take), length)
        offset += take
        length += take
        if (length === pageBytes) await flush()
      }
    },
    finish: async () => {
      await flush()
      return keys
    }
  }
}

export const writeTranscript = async (tx: CloudQueries, chat: Chat, store: StorePage) => {
  const header = writer(store)
  const { backupKey: _key, savedVersion: _saved, backupRetryAt: _retry, ...metadata } = chat
  await header.append(JSON.stringify(metadata))
  const index: z.infer<typeof transcriptIndex> = {
    format: 1,
    chatId: chat.chatId,
    version: chat.backupVersion,
    header: await header.finish(),
    tables: []
  }
  for (const table of tables) {
    const columns = getTableConfig(table).primaryKeys[0]!.columns
    const order = sql.join(
      columns.map((column) => sql.identifier(column.name)),
      sql`, `
    )
    const name = sql.identifier(getTableName(table))
    await tx.execute(
      sql`DECLARE transcript_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text as line FROM ${name} t WHERE chat_id=${chat.chatId} ORDER BY ${order}`
    )
    const data = writer(store)
    let count = 0
    for (;;) {
      const { rows } = await tx.execute<{ line: string }>(
        sql`FETCH FORWARD 16 FROM transcript_rows`
      )
      for (const { line } of rows) await data.append(line)
      count += rows.length
      if (rows.length < 16) break
    }
    await tx.execute(sql`CLOSE transcript_rows`)
    index.tables.push({ table: getTableName(table), keys: await data.finish(), count })
  }
  return index
}

async function* readRows(keys: string[], load: LoadPage) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let pending = ""
  for (const key of keys) {
    const lines = (pending + decoder.decode(await load(key), { stream: true })).split("\n")
    pending = lines.pop()!
    for (const line of lines) yield line
  }
  if (pending + decoder.decode()) throw new Error("Incomplete transcript row")
}

const savedHeader = z.object({
  userId: z.string(),
  chatId: z.string(),
  sealedValues: z.string().nullable()
})

export const restoreTranscript = async (
  tx: CloudQueries,
  chat: Chat,
  index: z.infer<typeof transcriptIndex>,
  load: LoadPage
) => {
  if (
    index.chatId !== chat.chatId ||
    index.version !== chat.savedVersion ||
    index.tables.length !== tables.length
  )
    throw new Error("Wrong transcript backup")
  let headers = 0
  for await (const line of readRows(index.header, load)) {
    const header = savedHeader.parse(JSON.parse(line))
    if (header.userId !== chat.userId || header.chatId !== chat.chatId)
      throw new Error("Wrong transcript owner")
    headers++
    if (chat.sealedValues === null && header.sealedValues)
      await tx.execute(
        sql`update cloud_chat set sealed_values=${header.sealedValues} where chat_id=${chat.chatId}`
      )
  }
  if (headers !== 1) throw new Error("Missing transcript header")
  for (const [position, table] of tables.entries()) {
    const saved = index.tables[position]!
    if (getTableName(table) !== saved.table) throw new Error("Wrong transcript table")
    const name = sql.identifier(saved.table)
    const [current] = (
      await tx.execute<{ count: number }>(
        sql`select count(*)::integer as count from ${name} where chat_id=${chat.chatId}`
      )
    ).rows
    if (current?.count === saved.count) continue
    let batch: string[] = []
    let length = 0
    let rows = 0
    const insert = async () => {
      if (!batch.length) return
      const data = "[" + batch.join(",") + "]"
      await tx.execute(
        sql`insert into ${name} select * from json_populate_recordset(null::${name},${data}::json) where chat_id=${chat.chatId} on conflict do nothing`
      )
      batch = []
      length = 0
    }
    for await (const line of readRows(saved.keys, load)) {
      batch.push(line)
      length += line.length
      rows++
      if (batch.length >= 128 || length >= pageBytes) await insert()
    }
    await insert()
    const [restored] = (
      await tx.execute<{ count: number }>(
        sql`select count(*)::integer as count from ${name} where chat_id=${chat.chatId}`
      )
    ).rows
    if (rows !== saved.count || restored?.count !== rows)
      throw new Error("Incomplete transcript backup")
  }
}
