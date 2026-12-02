import type { Probe, ProbeResult, Target } from "./model.js"

export interface Origins {
  readonly host: string
  readonly flyOrigin: string
}

export const originsOf = (target: Target): Origins => ({
  host: `https://${target.host}`,
  flyOrigin: `https://${target.flyOrigin}`
})

export const httpsProbe = (origins: Origins): Probe => ({
  host: (path) => probe(`${origins.host}${path}`),
  flyOrigin: (path, headers) => probe(`${origins.flyOrigin}${path}`, headers)
})

export const forwardTiming = (serverTiming: string | null): number | undefined => {
  const match = /cloud-forward;dur=(\d+(?:\.\d+)?)/.exec(serverTiming ?? "")
  return match === null ? undefined : Number(match[1])
}

const probe = async (
  url: string,
  headers: Readonly<Record<string, string>> = {}
): Promise<ProbeResult> => {
  const separator = url.includes("?") ? "&" : "?"
  const response = await fetch(`${url}${separator}probe=${Date.now()}`, {
    headers: { "cache-control": "no-cache", ...headers },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000)
  })
  const text = await response.text()
  const timing = forwardTiming(response.headers.get("server-timing"))
  return {
    status: response.status,
    body: parsed(text),
    ...(timing === undefined ? {} : { timing })
  }
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
