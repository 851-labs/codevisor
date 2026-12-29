import { rowsChatStore, type ChatStore } from "@codevisor/chat-core"
import type { ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"

import type { TurnState } from "./chat-prompts.js"
import type { PostgresChatRows } from "./postgres-chat-rows.js"
import { clearDelivery } from "./prompt-delivery.js"
import { promptQueue, takeSteer, releaseSteers } from "./prompt-rows.js"
import { appendWithArtifacts } from "./runner-artifacts.js"

export const cloudChatStore = (
  tx: CloudQueries,
  rows: PostgresChatRows,
  state: TurnState,
  serverId: string,
  cipher: ChatCipher
): ChatStore => {
  const base = rowsChatStore(rows, serverId, {
    turnStarted: Effect.sync(() => {
      state.turnLive = true
    }),
    turnEnded: Effect.promise(async () => {
      state.turnLive = false
      await releaseSteers(tx, rows.chatId)
      if (state.livePromptId === null) return
      const prompt = schema.cloudChatPrompt
      await tx
        .delete(prompt)
        .where(and(eq(prompt.chatId, rows.chatId), eq(prompt.promptId, state.livePromptId)))
      await clearDelivery(tx, rows.chatId)
      state.livePromptId = null
    })
  })

  return {
    ...base,
    together: (write, alsoWrite) =>
      base.together(
        (writes) =>
          write({
            ...writes,
            append: appendWithArtifacts(writes, rows, serverId),
            visiblePromptQueue: Effect.promise(() => promptQueue(tx, cipher, rows.chatId)),
            takeSteeredPrompt: (id) => Effect.promise(() => takeSteer(tx, cipher, rows.chatId, id)),
            releaseSteeredPrompts: (id) => Effect.promise(() => releaseSteers(tx, rows.chatId, id))
          }),
        alsoWrite
      )
  }
}
