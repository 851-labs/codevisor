import { apikey } from "@codevisor/cloud-db/schema"
import { eq, inArray } from "drizzle-orm"

import type { CloudEnv } from "./env.js"
import { forgetLegacyTunnelEndpoints } from "./legacy-inboxes.js"
import { metadataDeviceId } from "./machine-keys.js"
import { accountRealtime } from "./realtime.js"

export const removeMachine = async (
  env: CloudEnv,
  userId: string,
  deviceId: string,
  request?: Request
): Promise<boolean> => {
  const keys = await userApiKeys(env, userId)
  const revoked = keys.filter((row) => metadataDeviceId(row.metadata) === deviceId)
  await deleteApiKeys(
    env,
    revoked.map((row) => row.id)
  )
  await forgetLegacyTunnelEndpoints(env.DB, userId, deviceId)
  return accountRealtime(env, userId, request).removeMachine(deviceId)
}

const userApiKeys = (env: CloudEnv, userId: string) =>
  env.DB.select({ id: apikey.id, metadata: apikey.metadata })
    .from(apikey)
    .where(eq(apikey.referenceId, userId))

const deleteApiKeys = async (env: CloudEnv, ids: ReadonlyArray<string>): Promise<void> => {
  if (ids.length === 0) return

  await env.DB.delete(apikey).where(inArray(apikey.id, [...ids]))
}
