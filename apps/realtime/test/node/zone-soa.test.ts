import { describe, expect, it } from "vitest"

import { cloudflareApi } from "../../ops/cloudflare.js"
import { NXDOMAIN, type DnsReply } from "../../ops/dns-query.js"
import { setNegativeTtl, type NegativeTtlIo } from "../../ops/zone-soa.js"

const soa = {
  expire: 604_800,
  min_ttl: 1_800,
  mname: null,
  refresh: 10_000,
  retry: 2_400,
  rname: "dns.cloudflare.com",
  ttl: 3_600
}
const settings = {
  flatten_all_cnames: false,
  foundation_dns: false,
  multi_provider: false,
  ns_ttl: 86_400,
  soa
}

interface Sent {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

const cloudflare = (answer: (method: string, path: string, body: unknown) => Response) => {
  const sent: Sent[] = []
  const api = cloudflareApi({
    token: "t",
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const path = url.pathname.replace("/client/v4", "")
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined
      sent.push({ method: init?.method ?? "GET", path, body })
      if (path === "/zones")
        return Response.json({ success: true, errors: null, result: [{ id: "zone" }] })
      return answer(init?.method ?? "GET", path, body)
    }
  })
  return { api, sent }
}

const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result })

const storedSettings = () => {
  let current: Record<string, unknown> = structuredClone(settings)
  return (method: string, _path: string, body: unknown): Response => {
    if (method === "PATCH") current = { ...current, ...Object(body) }
    return ok(current)
  }
}

const nameservers = (minimumAfter: (call: number) => number) => {
  let calls = 0
  const ask = async (_address: string, name: string): Promise<DnsReply> => {
    calls += 1
    const minimum = minimumAfter(calls)
    return name === "codevisor.dev"
      ? { rcode: 0, addresses: [], soa: [{ section: "answer", ttl: minimum, minimum }] }
      : { rcode: NXDOMAIN, addresses: [], soa: [{ section: "authority", ttl: minimum, minimum }] }
  }
  return ask
}

const io = (api: NegativeTtlIo["api"], ask: NegativeTtlIo["ask"]) => {
  const lines: string[] = []
  let clock = 0
  const value: NegativeTtlIo = {
    api,
    zone: "codevisor.dev",
    nameservers: async () => [
      { name: "desiree.ns.cloudflare.com", address: "162.159.38.13" },
      { name: "ricardo.ns.cloudflare.com", address: "162.159.44.211" }
    ],
    ask,
    log: (line) => lines.push(line),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
    confirmTimeoutMs: 60_000
  }
  return { value, lines }
}

describe("lowering the zone's negative-caching time", () => {
  it("sends the whole SOA back with only min_ttl changed, then waits for both nameservers to serve it", async () => {
    const { api, sent } = cloudflare(storedSettings())
    const { value, lines } = io(
      api,
      nameservers((call) => (call <= 4 ? 1_800 : 60))
    )

    await setNegativeTtl(value, 60)

    expect(sent.filter((call) => call.method !== "GET")).toEqual([
      { method: "PATCH", path: "/zones/zone/dns_settings", body: { soa: { ...soa, min_ttl: 60 } } }
    ])
    expect(lines).toContain("read back: soa.min_ttl changed and nothing else")
    expect(lines.at(-1)).toBe(
      "confirmed: every nameserver serves SOA minimum 60 and returns it for a missing name"
    )
  })

  it("changes nothing when the zone already has that value, and still checks the nameservers", async () => {
    const { api, sent } = cloudflare(storedSettings())
    const { value } = io(
      api,
      nameservers(() => 1_800)
    )

    await setNegativeTtl(value, 1_800)

    expect(sent.every((call) => call.method === "GET")).toBe(true)
  })

  it("refuses a value outside Cloudflare's range before calling anything", async () => {
    const { api, sent } = cloudflare(storedSettings())
    const { value } = io(
      api,
      nameservers(() => 60)
    )

    for (const seconds of [59, 86_401, 1.5, Number.NaN]) {
      await expect(setNegativeTtl(value, seconds)).rejects.toThrow(/60 to 86400/)
    }
    expect(sent).toEqual([])
  })

  it("stops with Cloudflare's exact error when the change is refused", async () => {
    const { api } = cloudflare((method) =>
      method === "PATCH"
        ? Response.json(
            {
              success: false,
              errors: [{ code: 1015, message: "SOA settings are not available on this plan" }],
              result: null
            },
            { status: 400 }
          )
        : ok(settings)
    )
    const { value } = io(
      api,
      nameservers(() => 60)
    )

    await expect(setNegativeTtl(value, 60)).rejects.toThrow(
      "PATCH /zones/zone/dns_settings failed (400): 1015 SOA settings are not available on this plan"
    )
  })

  it("stops if any other DNS setting reads back different", async () => {
    let patched = false
    const { api } = cloudflare((method) => {
      if (method === "PATCH") patched = true
      return ok(patched ? { ...settings, ns_ttl: 3_600, soa: { ...soa, min_ttl: 60 } } : settings)
    })
    const { value } = io(
      api,
      nameservers(() => 60)
    )

    await expect(setNegativeTtl(value, 60)).rejects.toThrow(/Another DNS setting changed/)
  })

  it("names the nameserver that never serves the new value", async () => {
    const { api } = cloudflare(storedSettings())
    const { value } = io(api, async (address, name) =>
      address === "162.159.44.211"
        ? {
            rcode: name === "codevisor.dev" ? 0 : NXDOMAIN,
            addresses: [],
            soa: [
              {
                section: name === "codevisor.dev" ? "answer" : "authority",
                ttl: 1_800,
                minimum: 1_800
              }
            ]
          }
        : {
            rcode: name === "codevisor.dev" ? 0 : NXDOMAIN,
            addresses: [],
            soa: [
              { section: name === "codevisor.dev" ? "answer" : "authority", ttl: 60, minimum: 60 }
            ]
          }
    )

    await expect(setNegativeTtl(value, 60)).rejects.toThrow(
      /Not yet served by every nameserver: ricardo\.ns\.cloudflare\.com: zone SOA minimum 1800/
    )
  })
})
