import { AttachmentRef, PromptOrigin, type PromptQueueItem } from "@codevisor/api"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq, sql, ne, like } from "drizzle-orm"
import { Schema } from "effect"

export interface ChatPrompt {
  readonly text: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
  readonly origin?: PromptOrigin
  readonly sentByAgentId?: string
  readonly sentByAgentMachineId?: string
}

const StoredPrompt = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(AttachmentRef)),
  origin: Schema.optional(PromptOrigin),
  sentByAgentId: Schema.optional(Schema.String),
  sentByAgentMachineId: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String)
})

export const promptAddress = (chatId: string, promptId: string) =>
  chatAddress(chatId, "prompt", promptId)

export const enqueuePrompt = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  promptId: string,
  prompt: ChatPrompt
): Promise<void> => {
  await tx.insert(schema.cloudChatPrompt).values({
    chatId,
    promptId,
    position: sql`greatest(${Date.now()}::bigint, (select max(position) + 1 from ${schema.cloudChatPrompt} where chat_id = ${chatId} and state <> 'sent'))`,
    state: "pending",
    createdAt: new Date().toISOString(),
    sealed: await cipher.seal(promptAddress(chatId, promptId), JSON.stringify(prompt))
  })
}

export const openPrompt = async (
  cipher: ChatCipher,
  row: typeof schema.cloudChatPrompt.$inferSelect
) =>
  Schema.decodeUnknownSync(StoredPrompt)(
    JSON.parse(await cipher.open(promptAddress(row.chatId, row.promptId), row.sealed))
  )

export const pending = (tx: CloudQueries, chatId: string, visible = false) => {
  const prompt = schema.cloudChatPrompt
  return tx
    .select()
    .from(prompt)
    .where(
      and(
        eq(prompt.chatId, chatId),
        visible ? ne(prompt.state, "sent") : eq(prompt.state, "pending")
      )
    )
    .orderBy(asc(prompt.position), asc(prompt.promptId))
}

export const promptQueue = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string
): Promise<PromptQueueItem[]> => {
  const rows = await pending(tx, chatId, true)
  return Promise.all(rows.map((row) => queueItem(cipher, row)))
}
const queueItem = async (cipher: ChatCipher, row: typeof schema.cloudChatPrompt.$inferSelect) => {
  const stored = await openPrompt(cipher, row)
  return {
    ...stored,
    id: row.promptId,
    ...(row.state.startsWith("steering:") ? { steered: true } : {}),
    sessionId: row.chatId,
    createdAt: row.createdAt,
    updatedAt: stored.updatedAt ?? row.createdAt
  }
}

const claimed = (id: string) => "steering:" + id
const table = schema.cloudChatPrompt

export const claimSteer = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chat: typeof schema.cloudChat.$inferSelect,
  id: string,
  turn: string | undefined
) => {
  if (!turn || turn !== chat.livePromptId) return undefined
  const steerId = crypto.randomUUID()
  const [item] = await tx
    .update(table)
    .set({ state: claimed(steerId) })
    .where(and(eq(table.chatId, chat.chatId), eq(table.promptId, id), eq(table.state, "pending")))
    .returning()
  if (!item) return undefined
  return { steerId, item: await queueItem(cipher, item) }
}

export const takeSteer = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  id: string
) => {
  const [item] = await tx
    .delete(table)
    .where(and(eq(table.chatId, chatId), eq(table.state, claimed(id))))
    .returning()
  if (item) return queueItem(cipher, item)
  return undefined
}
export const releaseSteers = async (tx: CloudQueries, chatId: string, id?: string) => {
  const scope = id === undefined ? like(table.state, "steering:%") : eq(table.state, claimed(id))
  await tx
    .update(table)
    .set({ state: "pending" })
    .where(and(eq(table.chatId, chatId), scope))
}
