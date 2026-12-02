import { z } from "zod"

import type { CloudflareApi } from "./cloudflare.js"
import { field, untilLive } from "./live.js"
import type { Target } from "./model.js"

export const ADVERTISE_MARGIN_MS = 30 * 60_000

export interface AdvertiseIo {
  readonly target: Target
  readonly api: CloudflareApi
  readonly published: (host: string) => Promise<boolean>
  readonly discovery: () => Promise<unknown>
  readonly setFlyEnv: (values: Readonly<Record<string, string | undefined>>) => Promise<void>
  readonly log: (line: string) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}

const Identified = z.object({ id: z.string() })
const Created = z.object({ created_on: z.string() })

export const advertisedHosts = (target: Target) => ({
  api: target.apiHost,
  realtime: target.hostnames["realtime.codevisor.dev"] ?? target.host
})

export const advertise = async (io: AdvertiseIo): Promise<void> => {
  const hosts = advertisedHosts(io.target)
  const zones = await io.api.get(`/zones?name=${io.target.zone}`, z.array(Identified))
  if (zones[0] === undefined) throw new Error(`No Cloudflare zone ${io.target.zone}`)
  for (const host of Object.values(hosts)) {
    if (!(await io.published(host))) {
      throw new Error(`${host} isn't on both of Cloudflare's nameservers; refusing to advertise it`)
    }
    const records = await io.api.get(
      `/zones/${zones[0].id}/dns_records?name=${host}`,
      z.array(Created)
    )
    const created = Math.max(...records.map((record) => Date.parse(record.created_on)))
    if (!Number.isFinite(created)) throw new Error(`${host} has no DNS record; refusing`)
    const ageMs = io.now() - created
    if (ageMs < ADVERTISE_MARGIN_MS) {
      throw new Error(
        `${host}'s record is ${Math.floor(ageMs / 60_000)} min old; resolvers may still cache "doesn't exist" until it's 30 min old`
      )
    }
    io.log(
      `ok: ${host} is on both nameservers and its record is ${Math.floor(ageMs / 60_000)} min old`
    )
  }
  const expected = { api: `https://${hosts.api}`, realtime: `https://${hosts.realtime}` }
  await io.setFlyEnv({
    ADVERTISED_API_URL: expected.api,
    ADVERTISED_REALTIME_URL: expected.realtime
  })
  await untilLive(io, {
    what: `discovery advertising ${expected.api} and ${expected.realtime}`,
    check: async () => {
      const endpoints = field(await io.discovery(), "endpoints")
      return (
        field(endpoints, "api") === expected.api &&
        field(endpoints, "realtime") === expected.realtime
      )
    },
    timeoutMs: 5 * 60_000
  })
}

export const unadvertise = async (io: AdvertiseIo): Promise<void> => {
  await io.setFlyEnv({ ADVERTISED_API_URL: undefined, ADVERTISED_REALTIME_URL: undefined })
  await untilLive(io, {
    what: "discovery no longer advertising the api and realtime addresses",
    check: async () => field(await io.discovery(), "endpoints") === undefined,
    timeoutMs: 5 * 60_000
  })
}
