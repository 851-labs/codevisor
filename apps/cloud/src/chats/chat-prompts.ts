import { sentByAgentOf, type RunnerChatPromptCommand } from "@codevisor/api"
import { writeUserPrompt } from "@codevisor/chat-core"
import { type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import { cloudChatStore } from "./cloud-chat-store.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"
import { stagePrompt } from "./prompt-delivery.js"
import { openPrompt, pending, promptQueue } from "./prompt-rows.js"
export {
  openPrompt,
  promptQueue,
  promptAddress,
  enqueuePrompt,
  type ChatPrompt
} from "./prompt-rows.js"

export type PromptCommand = typeof RunnerChatPromptCommand.Type

export interface TurnState {
  turnLive: boolean
  livePromptId: string | null
}

export const publishQueue = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string
) => {
  const queue = await promptQueue(tx, cipher, rows.chatId)
  await cloudChatStore(tx, rows, state, serverId, cipher).together((writes) =>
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
    const store = cloudChatStore(tx, rows, state, serverId, cipher)
    yield* Effect.promise(() =>
      store.together((writes) =>
        writeUserPrompt(writes, serverId, {
          messageId: next.promptId,
          text: stored.text,
          sentByAgent: sentByAgentOf(stored),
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
    yield* Effect.promise(() => stagePrompt(tx, cipher, rows.chatId, command))
    return command
  })
