import type { CloudRelayInfo } from "@codevisor/api"

export const relayMap = (env: { readonly RELAY_MAP?: string | undefined }): CloudRelayInfo[] => {
  if (env.RELAY_MAP === undefined || env.RELAY_MAP === "") return []
  try {
    const parsed: unknown = JSON.parse(env.RELAY_MAP)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap(relayInfo)
  } catch {
    return []
  }
}

const relayInfo = (entry: unknown): CloudRelayInfo[] => {
  if (typeof entry !== "object" || entry === null) return []
  const { url, quicPort } = entry as { url?: unknown; quicPort?: unknown }
  if (typeof url !== "string" || !url.startsWith("https://")) return []
  return [{ url, ...(typeof quicPort === "number" ? { quicPort } : {}) }]
}
