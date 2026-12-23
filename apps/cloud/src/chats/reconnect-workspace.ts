import { chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { cloudChat } from "@codevisor/cloud-db/schema"
import { and, eq, ne } from "drizzle-orm"

import type { CloudEnv } from "../env.js"
import { afterCommit } from "./chat-routes.js"
import { followSandbox } from "./follow-sandbox.js"

export const reconnectWorkspace = async (
  env: CloudEnv,
  userId: string,
  workspaceId: string,
  deviceId: string,
  chatKey: string
) => {
  const key = fromBase64Url(chatKey)
  const cipher = await chatCipher(key)
  const pending = and(
    eq(cloudChat.userId, userId),
    eq(cloudChat.workspaceId, workspaceId),
    ne(cloudChat.deviceId, deviceId)
  )
  const chats = await env.DB.select({ id: cloudChat.chatId }).from(cloudChat).where(pending)
  for (const { id } of chats) {
    const moved = await env.DB.transaction(async (tx) => {
      const [chat] = await tx
        .select()
        .from(cloudChat)
        .where(and(pending, eq(cloudChat.chatId, id)))
        .for("update")
      if (!chat) return undefined
      return followSandbox(tx, chat, cipher, key, deviceId)
    })
    if (moved)
      await afterCommit(
        env,
        undefined,
        moved.chat,
        cipher,
        moved.revision,
        moved.command,
        moved.sealedKey
      )
  }
}
