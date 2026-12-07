import { toBase64Url } from "@codevisor/cloud-crypto"
import { machineInvite } from "@codevisor/cloud-db/schema"

import type { CloudEnv } from "../env.js"
import { sha256Hex } from "../tokens.js"

export const CLOUD_INVITER = { deviceId: "codevisor-cloud", name: "Codevisor Cloud" }

const INVITE_PREFIX = "cvi1"
const INVITE_TTL_MS = 10 * 60 * 1000

export const mintSandboxInvite = async (
  env: CloudEnv,
  userId: string,
  provider: string,
  now: number
): Promise<string> => {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  await env.DB.insert(machineInvite).values({
    tokenHash: await sha256Hex(token),
    userId,
    createdByDeviceId: CLOUD_INVITER.deviceId,
    createdByName: CLOUD_INVITER.name,
    createdAt: now,
    expiresAt: now + INVITE_TTL_MS,
    ephemeralProvider: provider
  })
  const serverUrl = (env.ADVERTISED_API_URL ?? env.PUBLIC_BASE_URL).replace(/\/+$/, "")
  return `${INVITE_PREFIX}.${toBase64Url(new TextEncoder().encode(serverUrl))}.${token}`
}
