import { defaultKeyHasher } from "@better-auth/api-key"
import { apikey } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"

import type { CloudEnv } from "./env.js"

export interface MachineKeyOwner {
  readonly userId: string
  readonly deviceId: string
  readonly expiresAtMs: number | undefined
}

export const verifyMachineKey = async (
  env: CloudEnv,
  key: string | undefined
): Promise<MachineKeyOwner | undefined> => {
  if (key === undefined) return undefined

  const row = await storedKey(env, await defaultKeyHasher(key))
  if (row === undefined || !isUsable(row, Date.now())) return undefined

  const deviceId = metadataDeviceId(row.metadata)
  if (deviceId === undefined) return undefined
  return { userId: row.referenceId, deviceId, expiresAtMs: row.expiresAt?.getTime() }
}

export const metadataDeviceId = (raw: string | null): string | undefined => {
  const value = decodedMetadata(raw)
  if (typeof value !== "object" || value === null || !("deviceId" in value)) return undefined
  return typeof value.deviceId === "string" ? value.deviceId : undefined
}

export const metadataPublicKey = (raw: string | null): string | undefined => {
  const value = decodedMetadata(raw)
  if (typeof value !== "object" || value === null || !("publicKey" in value)) return undefined
  return typeof value.publicKey === "string" ? value.publicKey : undefined
}

interface StoredKey {
  readonly referenceId: string
  readonly metadata: string | null
  readonly enabled: boolean | null
  readonly expiresAt: Date | null
}

const maxMetadataEncodings = 2

const storedKey = async (env: CloudEnv, hashedKey: string): Promise<StoredKey | undefined> => {
  const [row] = await env.DB.select({
    referenceId: apikey.referenceId,
    metadata: apikey.metadata,
    enabled: apikey.enabled,
    expiresAt: apikey.expiresAt
  })
    .from(apikey)
    .where(eq(apikey.key, hashedKey))
    .limit(1)
  return row
}

const isUsable = (row: StoredKey, now: number): boolean =>
  row.enabled !== false && (row.expiresAt === null || row.expiresAt.getTime() > now)

const decodedMetadata = (raw: string | null): unknown => {
  let value: unknown = raw
  for (let depth = 0; depth < maxMetadataEncodings && typeof value === "string"; depth += 1) {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  return value
}
