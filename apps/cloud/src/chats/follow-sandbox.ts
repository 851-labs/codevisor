import { generateDeviceKeyPair, toBase64Url } from "@codevisor/cloud-crypto"
import type { ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import type { CloudQueries } from "@codevisor/cloud-db"
import { apikey, type cloudChat, runnerWorkspace, sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, sql } from "drizzle-orm"

import { metadataDeviceId, metadataPublicKey } from "../machine-keys.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { CLOUD_INVITER } from "../sandboxes/invites.js"
import { transferChat } from "./chat-recovery.js"
import { stagePrompt } from "./prompt-delivery.js"

export const followSandbox = async (
  tx: CloudQueries,
  chat: typeof cloudChat.$inferSelect,
  cipher: ChatCipher,
  key: Uint8Array,
  expectedDeviceId?: string
) => {
  const { chatId, userId, deviceId: fromDeviceId } = chat
  const record = sql`${sandboxRecord.record}::jsonb`
  const placement = tx
    .select({ id: runnerWorkspace.sandboxId })
    .from(runnerWorkspace)
    .where(and(eq(runnerWorkspace.userId, userId), eq(runnerWorkspace.id, chat.workspaceId ?? "")))
  const targets = await tx
    .select({
      deviceId: sql<string | null>`${record}->>'deviceId'`,
      state: sql<string>`${record}->>'state'`
    })
    .from(sandboxRecord)
    .where(
      and(
        eq(sandboxRecord.userId, userId),
        chat.workspaceId ? eq(sandboxRecord.id, placement) : undefined,
        sql`${record}->>'createdOn' = ${CLOUD_INVITER.deviceId}`,
        sql`(${record}->'previousDeviceIds' @> ${JSON.stringify([fromDeviceId])}::jsonb or ${record}->>'replacingDevice' = ${fromDeviceId})`
      )
    )
    .for("share")
  if (!targets.length) return undefined
  const ready = targets.filter((row) => row.state === "ready")
  const deviceId = ready[0]?.deviceId
  if (expectedDeviceId !== undefined && deviceId !== expectedDeviceId) return undefined
  if (ready.length !== 1 || !deviceId || deviceId === fromDeviceId)
    throw new SandboxFailure(409, "This sandbox is still recovering")
  const credentials = await tx
    .select({ metadata: apikey.metadata, enabled: apikey.enabled, expiresAt: apikey.expiresAt })
    .from(apikey)
    .where(eq(apikey.referenceId, userId))
  if (credentials.some((item) => metadataDeviceId(item.metadata) === fromDeviceId))
    throw new SandboxFailure(409, "The previous sandbox is still registered")
  const target = credentials.find(
    (item) =>
      metadataDeviceId(item.metadata) === deviceId &&
      item.enabled !== false &&
      (!item.expiresAt || item.expiresAt.getTime() > Date.now())
  )
  const publicKey = metadataPublicKey(target?.metadata ?? null)
  if (!publicKey) throw new SandboxFailure(409, "The replacement hasn't signed in yet")
  const sealedKey = sealForDevices(
    generateDeviceKeyPair().secretKey,
    [{ deviceId, publicKey }],
    new TextEncoder().encode(JSON.stringify({ chatId, key: toBase64Url(key) }))
  )
  const moved = await transferChat(tx, cipher, {
    chatId,
    userId,
    fromDeviceId,
    deviceId,
    sourceRemoved: true,
    resumePrompt: !!chat.workspaceId
  })
  const envelope = JSON.stringify(sealedKey)
  if (moved.command) await stagePrompt(tx, cipher, chatId, moved.command, envelope)
  return { ...moved, sealedKey: envelope }
}
