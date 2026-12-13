import { rowsChatStore, type ChatStore } from "@codevisor/chat-core"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import type { TurnState } from "./chat-prompts.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"

export const cloudChatStore = (
  tx: CloudQueries,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string
): ChatStore =>
  rowsChatStore(rows, serverId, {
    turnStarted: Effect.sync(() => {
      state.turnLive = true
    }),
    turnEnded: Effect.promise(async () => {
      state.turnLive = false
      if (state.livePromptId === null) return
      const prompt = schema.cloudChatPrompt
      await tx
        .delete(prompt)
        .where(and(eq(prompt.chatId, rows.chatId), eq(prompt.promptId, state.livePromptId)))
      state.livePromptId = null
    })
  })
