import { AttachmentRef, type PromptOrigin } from "@codevisor/api"
import {
  endsTurn,
  jsonRecord,
  projectChatEvent,
  startsTurn,
  userPromptPayload,
  type ChatBatchEvent,
  type ChatEventRow
} from "@codevisor/chat-store"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq } from "drizzle-orm"
import { Effect, Schema } from "effect"

import type { ChatCipher } from "./chat-cipher.js"
import { chatAddress } from "./chat-flush.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"

export interface ChatPrompt {
  readonly text: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
  readonly origin?: PromptOrigin
}

export interface PromptCommand {
  readonly type: "prompt"
  readonly promptId: string
  readonly text: string
  readonly attachments?: ReadonlyArray<AttachmentRef>
}

export interface TurnState {
  turnLive: boolean
  livePromptId: string | null
}

const StoredPrompt = Schema.Struct({
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(AttachmentRef)),
  origin: Schema.optional(Schema.String)
})

const promptAddress = (chatId: string, promptId: string) => chatAddress(chatId, "prompt", promptId)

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
    position: Date.now(),
    state: "pending",
    createdAt: new Date().toISOString(),
    sealed: await cipher.seal(promptAddress(chatId, promptId), JSON.stringify(prompt))
  })
}

export const followTurns = async (
  tx: CloudQueries,
  chatId: string,
  state: TurnState,
  applied: ReadonlyArray<ChatBatchEvent>
): Promise<void> => {
  for (const event of applied) {
    const payload = jsonRecord(event.payload) ?? {}
    if (startsTurn(event.kind, payload)) state.turnLive = true
    if (!endsTurn(event.kind, payload)) continue
    state.turnLive = false
    if (state.livePromptId !== null) {
      const prompt = schema.cloudChatPrompt
      await tx
        .delete(prompt)
        .where(and(eq(prompt.chatId, chatId), eq(prompt.promptId, state.livePromptId)))
      state.livePromptId = null
    }
  }
}

export const dispatchNextPrompt = (
  tx: CloudQueries,
  cipher: ChatCipher,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string
) =>
  Effect.gen(function* () {
    if (state.turnLive || state.livePromptId !== null) return undefined
    const prompt = schema.cloudChatPrompt
    const [next] = yield* Effect.promise(() =>
      tx
        .select()
        .from(prompt)
        .where(and(eq(prompt.chatId, rows.chatId), eq(prompt.state, "pending")))
        .orderBy(asc(prompt.position))
        .limit(1)
    )
    if (next === undefined) return undefined
    const stored = Schema.decodeUnknownSync(StoredPrompt)(
      JSON.parse(
        yield* Effect.promise(() =>
          cipher.open(promptAddress(rows.chatId, next.promptId), next.sealed)
        )
      )
    )
    const attachments = stored.attachments ?? []
    yield* Effect.promise(() =>
      tx
        .update(prompt)
        .set({ state: "sent" })
        .where(and(eq(prompt.chatId, rows.chatId), eq(prompt.promptId, next.promptId)))
    )
    state.livePromptId = next.promptId
    const now = new Date().toISOString()
    const event: ChatEventRow = {
      session_id: rows.chatId,
      revision: yield* rows.nextRevision,
      global_event_id: null,
      server_id: serverId,
      kind: "session.output",
      created_at: now,
      payload: JSON.stringify({
        ...userPromptPayload(
          {
            messageId: next.promptId,
            text: stored.text,
            attachments: attachments.length === 0 ? undefined : attachments,
            origin: stored.origin === "system" ? "system" : undefined,
            sentAt: next.createdAt,
            startsTurn: true
          },
          now
        ),
        serverId
      }),
      chat_item_id: null
    }
    yield* rows.insertEvent(event)
    yield* projectChatEvent(rows, event)
    const command: PromptCommand = {
      type: "prompt",
      promptId: next.promptId,
      text: stored.text,
      ...(attachments.length === 0 ? {} : { attachments })
    }
    return command
  })
