import type { CloudBindings } from "./env.js"

export interface AdvertisedEndpoints {
  readonly api: string
  readonly realtime: string
}

export const advertisedEndpoints = (
  env: Pick<CloudBindings, "ADVERTISED_API_URL" | "ADVERTISED_REALTIME_URL">
): AdvertisedEndpoints | undefined => {
  const api = origin(env.ADVERTISED_API_URL)
  const realtime = origin(env.ADVERTISED_REALTIME_URL)
  return api === undefined || realtime === undefined ? undefined : { api, realtime }
}

const origin = (value: string | undefined): string | undefined => {
  if (value === undefined || value === "") return undefined
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined
  } catch {
    return undefined
  }
}
