import { chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { cloudChat } from "@codevisor/cloud-db/schema"
import { and, asc, eq, ne } from "drizzle-orm"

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
  const transfers = await env.DB.transaction(async (tx) => {
    const chats = await tx
      .select()
      .from(cloudChat)
      .where(pending)
      .orderBy(asc(cloudChat.chatId))
      .for("update")
    const moved = []
    for (const chat of chats) {
      const transfer = await followSandbox(tx, chat, cipher, key, deviceId)
      if (transfer) moved.push(transfer)
    }
    return moved
  })
  for (const moved of transfers) {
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
