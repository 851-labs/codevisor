import { AttachmentRef, type PromptOrigin, type RunnerChatPromptCommand } from "@codevisor/api"
import { writeUserPrompt } from "@codevisor/chat-core"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, eq } from "drizzle-orm"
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
