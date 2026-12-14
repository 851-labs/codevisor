import {
  chatAssistantSummary,
  parseJsonRecord,
  pendingQuestionFromRaw,
  readTranscriptText,
  type AgentHost
} from "@codevisor/chat-store"
import type { ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, desc, eq } from "drizzle-orm"
import { Effect } from "effect"

import { sendChatPrompt } from "./chat-prompt-routes.js"
import type { PromptCommand } from "./chat-prompts.js"
import { postgresChatRows, type PostgresChatRows } from "./postgres-chat-rows.js"

export interface SentPrompt {
  readonly revision: number
  readonly command: PromptCommand | undefined
}

export interface CloudAgentHost extends AgentHost<never> {
  readonly sent: () => ReadonlyArray<SentPrompt>
}

const latestItem = (tx: CloudQueries, chatId: string, role?: "assistant") => {
  const item = schema.cloudChatItem
  return tx
    .select({ itemId: item.itemId, status: item.status })
    .from(item)
    .where(and(eq(item.chatId, chatId), ...(role === undefined ? [] : [eq(item.role, role)])))
    .orderBy(desc(item.position))
    .limit(1)
    .then(([row]) => row)
}

const lastReplyOf = (tx: CloudQueries, rows: PostgresChatRows) =>
  Effect.gen(function* () {
    const assistant = yield* Effect.promise(() => latestItem(tx, rows.chatId, "assistant"))
    if (assistant === undefined) return ""
    const summary = yield* chatAssistantSummary(rows, assistant.itemId)
    const key = summary.textResource?.entryKey
    if (key === undefined) return summary.text
    return (yield* readTranscriptText(rows, assistant.itemId, key)).trim()
  })

export const cloudAgentHost = (
  tx: CloudQueries,
  cipher: ChatCipher,
  chat: typeof schema.cloudChat.$inferSelect
): CloudAgentHost => {
  const sent: Array<SentPrompt> = []
  return {
    sent: () => sent,
    facts: (agentId) =>
      Effect.gen(function* () {
        if (agentId !== chat.chatId) return undefined
        const rows = postgresChatRows(tx, cipher, chat)
        const info = parseJsonRecord((yield* rows.sessionState("session_info_update")) ?? "")
        const latest = yield* Effect.promise(() => latestItem(tx, chat.chatId))
        return {
          title: typeof info?.title === "string" ? info.title : "",
          errored: latest?.status === "failed",
          working: chat.turnLive || chat.livePromptId !== null,
          needsUser: false,
          pendingQuestion: pendingQuestionFromRaw(yield* rows.sessionValue("pendingQuestion")),
          lastReply: yield* lastReplyOf(tx, rows)
        }
      }),
    send: (_agentId, prompt) =>
      Effect.gen(function* () {
        const promptId = crypto.randomUUID()
        const result = yield* sendChatPrompt(tx, cipher, chat, promptId, { text: prompt.text })
        sent.push(result)
        return result.command?.promptId === promptId ? ("sent" as const) : ("queued" as const)
      })
  }
}
