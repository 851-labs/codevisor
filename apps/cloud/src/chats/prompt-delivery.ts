import { RunnerChatPromptCommand } from "@codevisor/api"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChat, cloudChatSessionState as state } from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Schema } from "effect"

import type { CloudEnv } from "../env.js"
import { accountRealtime } from "../realtime.js"
import { acknowledgeEvent } from "./events/event-state.js"
import type { SessionAccess } from "./machine-session.js"

export const deliveryKey = "prompt-delivery"
const pending = Schema.Struct({
  command: RunnerChatPromptCommand,
  sealedKey: Schema.optional(Schema.String),
  retryAt: Schema.optional(Schema.Number)
})
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(pending))
const address = (id: string) => chatAddress(id, deliveryKey)
const matches = (id: string) => and(eq(state.chatId, id), eq(state.stateKey, deliveryKey))

export const stagePrompt = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  command: typeof RunnerChatPromptCommand.Type,
  sealedKey?: string
) => {
  const sealed = await cipher.seal(address(chatId), JSON.stringify({ command, sealedKey }))
  await tx
    .insert(state)
    .values({ chatId, stateKey: deliveryKey, revision: 1, sealed })
    .onConflictDoUpdate({ target: [state.chatId, state.stateKey], set: { sealed } })
}

export const clearDelivery = async (tx: CloudQueries, chatId: string) => {
  await tx.delete(state).where(matches(chatId))
}

export const deliverPrompt = async (
  env: CloudEnv,
  request: Request | undefined,
  access: SessionAccess,
  scheduled = false
) => {
  const { chatId, deviceId, userId, cipher } = access
  const result = await env.DB.transaction(async (tx) => {
    const [chat] = await tx
      .select({ live: cloudChat.livePromptId })
      .from(cloudChat)
      .where(
        and(
          eq(cloudChat.chatId, chatId),
          eq(cloudChat.deviceId, deviceId),
          eq(cloudChat.userId, userId)
        )
      )
      .for("update")
    if (!chat?.live) return undefined
    const [row] = await tx.select({ sealed: state.sealed }).from(state).where(matches(chatId))
    if (!row) return undefined
    const { command, sealedKey, retryAt } = decode(await cipher.open(address(chatId), row.sealed))
    if (command.promptId !== chat.live) return undefined
    const now = env.sandboxRuntime?.clock.now() ?? Date.now()
    if (scheduled && retryAt && retryAt > now) return undefined
    const sealed = await cipher.seal(chatAddress(chatId, "command"), JSON.stringify(command))
    const response = await accountRealtime(env, userId, request)
      .queueChatCommand(deviceId, {
        chatId,
        sealed,
        ...(sealedKey && { sealedKey })
      })
      .catch(() => undefined)
    const accepted = response?.outcome === "queued"
    if (accepted) await clearDelivery(tx, chatId)
    else {
      const retry = await cipher.seal(
        address(chatId),
        JSON.stringify({ command, sealedKey, retryAt: now + 30_000 })
      )
      await tx.update(state).set({ sealed: retry }).where(matches(chatId))
    }
    return { accepted, id: command.promptId }
  })
  if (result?.accepted) await acknowledgeEvent(env.DB, chatId, cipher, result.id)
  return result?.accepted === false ? result.id : undefined
}
