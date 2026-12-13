import { settleAttention } from "@codevisor/chat-store"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq, isNotNull, lte } from "drizzle-orm"

import type { CloudEnv } from "../env.js"
import { decodeAttention, encodeAttention } from "./chat-attention.js"

export type ChatChanged = (userId: string, chatId: string, revision: number) => Promise<unknown>

export const settleCloudChats = async (
  db: CloudEnv["DB"],
  chatChanged: ChatChanged,
  now = new Date().toISOString()
) => {
  const chat = schema.cloudChat
  const due = await db
    .select({ chatId: chat.chatId })
    .from(chat)
    .where(and(isNotNull(chat.attentionSettleAt), lte(chat.attentionSettleAt, now)))
    .limit(500)
  for (const { chatId } of due) {
    const settled = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(chat).where(eq(chat.chatId, chatId)).for("update")
      if (row === undefined) return undefined
      const { state, held } = decodeAttention(row.attention)
      const prompt = schema.cloudChatPrompt
      const [queued] = await tx
        .select({ promptId: prompt.promptId })
        .from(prompt)
        .where(and(eq(prompt.chatId, chatId), eq(prompt.state, "pending")))
        .limit(1)
      const step = settleAttention(state, { held, hasQueuedPrompts: queued !== undefined }, now)
      await tx
        .update(chat)
        .set(encodeAttention({ state: step.state, held }))
        .where(eq(chat.chatId, chatId))
      return step.finishedTurn ? row : undefined
    })
    if (settled !== undefined) {
      await chatChanged(settled.userId, chatId, settled.revision).catch(() => undefined)
    }
  }
}
