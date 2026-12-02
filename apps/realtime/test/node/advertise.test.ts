import { describe, expect, it } from "vitest"

import { advertise, unadvertise, type AdvertiseIo } from "../../ops/advertise.js"
import { cloudflareApi } from "../../ops/cloudflare.js"
import { PRODUCTION } from "../../ops/model.js"

const minutes = 60_000
const created = Date.parse("2026-12-02T18:22:00Z")

const io = (options: { readonly ageMs: number; readonly published?: boolean }) => {
  let env: Record<string, string | undefined> = {}
  const sets: Record<string, string | undefined>[] = []
  let clock = created + options.ageMs
  const value: AdvertiseIo = {
    target: PRODUCTION,
    api: cloudflareApi({
      token: "t",
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input)
        if (url.pathname.endsWith("/zones"))
          return Response.json({ success: true, result: [{ id: "zone" }] })
        return Response.json({
          success: true,
          result: [{ created_on: new Date(created).toISOString() }]
        })
      }
    }),
    published: async () => options.published ?? true,
    discovery: async () =>
      env.ADVERTISED_API_URL === undefined
        ? { service: "codevisor-cloud" }
        : { endpoints: { api: env.ADVERTISED_API_URL, realtime: env.ADVERTISED_REALTIME_URL } },
    setFlyEnv: async (values) => {
      sets.push(values)
      env = { ...env, ...values }
    },
    log: () => undefined,
    sleep: async (ms) => void (clock += ms),
    now: () => clock
  }
  return { value, sets }
}

describe("advertising the new addresses to clients", () => {
  it("advertises both names once each has been on both nameservers for 30 minutes", async () => {
    const { value, sets } = io({ ageMs: 31 * minutes })
    await advertise(value)
    expect(sets).toEqual([
      {
        ADVERTISED_API_URL: "https://api.codevisor.dev",
        ADVERTISED_REALTIME_URL: "https://realtime.codevisor.dev"
      }
    ])
  })

  it("refuses while a resolver may still cache that a name doesn't exist, or a nameserver lacks it", async () => {
    const young = io({ ageMs: 12 * minutes })
    await expect(advertise(young.value)).rejects.toThrow(/12 min old/)
    expect(young.sets).toEqual([])

    const unpublished = io({ ageMs: 60 * minutes, published: false })
    await expect(advertise(unpublished.value)).rejects.toThrow(/isn't on both/)
    expect(unpublished.sets).toEqual([])
  })

  it("takes the addresses back out of discovery", async () => {
    const { value, sets } = io({ ageMs: 60 * minutes })
    await advertise(value)
    await unadvertise(value)
    expect(sets.at(-1)).toEqual({
      ADVERTISED_API_URL: undefined,
      ADVERTISED_REALTIME_URL: undefined
    })
  })
})
