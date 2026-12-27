import { REALTIME_INTERNAL_PREFIX, type RealtimeSigner } from "@codevisor/cloud-realtime"

import type { ArchiveObjects } from "../sandboxes/archive-parts.js"
import type { NodeServerConfig } from "./config.js"

export const archiveObjects = (
  { bindings, edgeTrust, onFly }: NodeServerConfig,
  signer: RealtimeSigner
): ArchiveObjects | undefined => {
  if (!onFly && !bindings.REALTIME_URL && bindings.DEV_AUTH !== "1") return undefined
  const base = bindings.REALTIME_URL ?? bindings.PUBLIC_BASE_URL
  const request = async (method: string, key: string, bytes?: Uint8Array) => {
    const response = await fetch(
      new URL(REALTIME_INTERNAL_PREFIX + "/sandbox-archives/" + encodeURIComponent(key), base),
      {
        method,
        redirect: "error",
        headers: {
          authorization: "Bearer " + (await signer.internalToken()),
          ...(edgeTrust.forwardSecret ? { "x-codevisor-archive": edgeTrust.forwardSecret } : {})
        },
        ...(bytes ? { body: Uint8Array.from(bytes) } : {}),
        signal: AbortSignal.timeout(60_000)
      }
    )
    if (!response.ok) throw new Error("Sandbox file storage returned " + String(response.status))
    return response
  }
  return {
    put: async (key, bytes) => {
      await request("PUT", key, bytes)
    },
    get: async (key) => new Uint8Array(await (await request("GET", key)).arrayBuffer()),
    remove: async (key) => {
      await request("DELETE", key)
    }
  }
}
