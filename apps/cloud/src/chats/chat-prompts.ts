import {
  AttachmentRef,
  PromptOrigin,
  type PromptQueueItem,
  type RunnerChatPromptCommand
} from "@codevisor/api"
import { writeUserPrompt } from "@codevisor/chat-core"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq, sql } from "drizzle-orm"
import { Effect, Schema } from "effect"

import { cloudChatStore } from "./cloud-chat-store.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"

export interface ChatPrompt {
  readonly text: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
  readonly origin?: PromptOrigin
}

export type PromptCommand = typeof RunnerChatPromptCommand.Type

export interface TurnState {
  turnLive: boolean
  livePromptId: string | null
}

const StoredPrompt = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(AttachmentRef)),
  origin: Schema.optional(PromptOrigin),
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
    position: sql`greatest(${Date.now()}::bigint, (select max(position) + 1 from ${schema.cloudChatPrompt} where chat_id = ${chatId} and state = 'pending'))`,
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

const pending = (tx: CloudQueries, chatId: string) => {
  const prompt = schema.cloudChatPrompt
  return tx
    .select()
    .from(prompt)
    .where(and(eq(prompt.chatId, chatId), eq(prompt.state, "pending")))
    .orderBy(asc(prompt.position), asc(prompt.promptId))
}

export const promptQueue = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string
): Promise<PromptQueueItem[]> => {
  const rows = await pending(tx, chatId)
  return Promise.all(
    rows.map(async (row) => {
      const stored = await openPrompt(cipher, row)
      return {
        ...stored,
        id: row.promptId,
        sessionId: chatId,
        createdAt: row.createdAt,
        updatedAt: stored.updatedAt ?? row.createdAt
      }
    })
  )
}

export const publishQueue = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string
) => {
  const queue = await promptQueue(tx, cipher, rows.chatId)
  await cloudChatStore(tx, rows, state, serverId).together((writes) =>
    writes.append("session.queue.updated", { queue })
  )
  return queue
}

export const dispatchNextPrompt = (
  tx: CloudQueries,
  cipher: ChatCipher,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string,
  enqueuedId?: string
) =>
  Effect.gen(function* () {
    if (state.turnLive || state.livePromptId !== null) return undefined
    const prompt = schema.cloudChatPrompt
    const [next] = yield* Effect.promise(() => pending(tx, rows.chatId).limit(1))
    if (next === undefined) return undefined
    const stored = yield* Effect.promise(() => openPrompt(cipher, next))
    const attachments = stored.attachments ?? []
    yield* Effect.promise(() =>
      tx
        .update(prompt)
        .set({ state: "sent" })
        .where(and(eq(prompt.chatId, rows.chatId), eq(prompt.promptId, next.promptId)))
    )
    state.livePromptId = next.promptId
    const store = cloudChatStore(tx, rows, state, serverId)
    yield* Effect.promise(() =>
      store.together((writes) =>
        writeUserPrompt(writes, serverId, {
          messageId: next.promptId,
          text: stored.text,
          attachments: attachments.length === 0 ? undefined : attachments,
          origin: stored.origin === "system" ? "system" : undefined,
          sentAt: next.createdAt,
          startsTurn: true
        })
      )
    )
    if (next.promptId !== enqueuedId)
      yield* Effect.promise(() => publishQueue(tx, cipher, rows, state, serverId))
    const start = yield* rows.runnerStart
    const command: PromptCommand = {
      type: "prompt",
      promptId: next.promptId,
      ...(start === undefined ? {} : { assignmentId: start.commandId }),
      text: stored.text,
      ...(attachments.length === 0 ? {} : { attachments })
    }
    return command
  })
