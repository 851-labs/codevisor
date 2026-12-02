import { describe, expect, it } from "vitest"
import { z } from "zod"

import { addApiHost, edgeRuleRef, removeApiHost, type ApiHostIo } from "../../ops/api-host.js"
import { cloudflareApi } from "../../ops/cloudflare.js"
import { REHEARSAL, type DnsRecord } from "../../ops/model.js"

interface World {
  records: Map<string, DnsRecord[]>
  rules: { id: string; ref: string }[] | undefined
  domains: { hostname: string; service: string }[]
  certificate: boolean
  edgeSecret: string | undefined
  advertised: boolean
  calls: string[]
}

const world = (): World => ({
  records: new Map(),
  rules: undefined,
  domains: [],
  certificate: false,
  edgeSecret: undefined,
  advertised: false,
  calls: []
})

const PostedRecord = z.object({
  name: z.string(),
  type: z.string(),
  content: z.string(),
  proxied: z.boolean()
})

const ok = (result: unknown) => Response.json({ success: true, errors: null, result })

const fakeApi = (state: World) =>
  cloudflareApi({
    token: "t",
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const path = url.pathname.replace("/client/v4", "")
      const method = init?.method ?? "GET"
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined
      if (method !== "GET") state.calls.push(`${method} ${path}`)
      if (path === "/zones") return ok([{ id: "zone" }])
      if (path.endsWith("/workers/domains")) return ok(state.domains)
      if (path === "/zones/zone/dns_records" && method === "GET") {
        return ok(state.records.get(url.searchParams.get("name") ?? "") ?? [])
      }
      if (path === "/zones/zone/dns_records" && method === "POST") {
        const record = PostedRecord.parse(body)
        const id = `r-${state.calls.length}`
        state.records.set(record.name, [
          ...(state.records.get(record.name) ?? []),
          { id, ...record }
        ])
        return ok({ id })
      }
      if (path.startsWith("/zones/zone/dns_records/") && method === "DELETE") {
        const id = path.split("/").at(-1)
        for (const [name, found] of state.records)
          state.records.set(
            name,
            found.filter((record) => record.id !== id)
          )
        return new Response(null, { status: 204 })
      }
      if (path.endsWith("/entrypoint") && method === "GET") {
        return state.rules === undefined
          ? Response.json(
              { success: false, errors: [{ code: 10003, message: "not found" }] },
              { status: 404 }
            )
          : ok({ id: "rs", rules: state.rules })
      }
      if (path.endsWith("/entrypoint") && method === "PUT") {
        state.rules = [
          { id: "rule-1", ref: Reflect.get(Object(Reflect.get(Object(body), "rules"))[0], "ref") }
        ]
        return ok({ id: "rs" })
      }
      if (path === "/zones/zone/rulesets/rs/rules" && method === "POST") {
        state.rules = [
          ...(state.rules ?? []),
          { id: "rule-2", ref: String(Reflect.get(Object(body), "ref")) }
        ]
        return ok({ id: "rs" })
      }
      if (path.startsWith("/zones/zone/rulesets/rs/rules/") && method === "DELETE") {
        state.rules = (state.rules ?? []).filter((rule) => rule.id !== path.split("/").at(-1))
        return ok({ id: "rs" })
      }
      return Response.json(
        { success: false, errors: [{ code: 1, message: `unknown ${method} ${path}` }] },
        { status: 400 }
      )
    }
  })

const io = (state: World): ApiHostIo => {
  let clock = 0
  return {
    target: REHEARSAL,
    api: fakeApi(state),
    fly: {
      addCertificate: async () => ({
        name: `_acme-challenge.${REHEARSAL.apiHost}`,
        target: `${REHEARSAL.apiHost}.x1.flydns.net`
      }),
      servesCertificate: async () => {
        state.certificate = state.records.has(`_acme-challenge.${REHEARSAL.apiHost}`)
        return state.certificate
      },
      removeCertificate: async () => void (state.certificate = false),
      setEdgeSecret: async (secret) => void (state.edgeSecret = secret)
    },
    published: async (host) => (state.records.get(host) ?? []).length > 0,
    pinned: async (path) =>
      path === "/health"
        ? { status: 200, body: { ok: true, service: "cloud", runtime: "node" } }
        : {
            status: 200,
            body: { edge: state.edgeSecret !== undefined, via: "edge", client: "203.0.113.9" }
          },
    advertised: async () => state.advertised,
    log: () => undefined,
    sleep: async (ms) => void (clock += ms),
    now: () => clock
  }
}

describe("adding the api hostname", () => {
  it("creates only new things, in an order that's never half-served, and checks it pinned", async () => {
    const state = world()
    await addApiHost(io(state), "acct")

    expect(state.calls).toEqual([
      "POST /zones/zone/dns_records",
      "PUT /zones/zone/rulesets/phases/http_request_late_transform/entrypoint",
      "POST /zones/zone/dns_records"
    ])
    expect(state.records.get(REHEARSAL.apiHost)).toMatchObject([
      { type: "CNAME", content: REHEARSAL.flyOrigin, proxied: true }
    ])
    expect(state.records.get(`_acme-challenge.${REHEARSAL.apiHost}`)).toMatchObject([
      { type: "CNAME", proxied: false }
    ])
    expect(state.rules).toEqual([{ id: "rule-1", ref: edgeRuleRef(REHEARSAL.apiHost) }])
    expect(state.edgeSecret).toMatch(/^[0-9a-f]{64}$/)
  })

  it("adds its header rule beside the zone's other rules without replacing them", async () => {
    const state = world()
    state.rules = [{ id: "theirs", ref: "codevisor_edge_secret" }]
    await addApiHost(io(state), "acct")

    expect(state.rules.map((rule) => rule.ref)).toEqual([
      "codevisor_edge_secret",
      edgeRuleRef(REHEARSAL.apiHost)
    ])
  })

  it("refuses when the name already has a record or is a Worker's custom domain", async () => {
    const taken = world()
    taken.records.set(REHEARSAL.apiHost, [
      { id: "x", type: "A", content: "192.0.2.1", proxied: true }
    ])
    await expect(addApiHost(io(taken), "acct")).rejects.toThrow(/already has DNS records/)
    expect(taken.calls).toEqual([])

    const worker = world()
    worker.domains = [{ hostname: REHEARSAL.apiHost, service: "someone" }]
    await expect(addApiHost(io(worker), "acct")).rejects.toThrow(/custom domain/)
    expect(worker.calls).toEqual([])
  })

  it("runs again safely after a partial run", async () => {
    const state = world()
    await addApiHost(io(state), "acct")
    state.calls.length = 0

    await addApiHost(io(state), "acct")
    expect(state.calls).toEqual([])
  })

  it("removes everything it added, but never once discovery advertises the name", async () => {
    const advertised = world()
    await addApiHost(io(advertised), "acct")
    advertised.advertised = true
    await expect(removeApiHost(io(advertised))).rejects.toThrow(/advertises/)

    const state = world()
    state.rules = [{ id: "theirs", ref: "codevisor_edge_secret" }]
    await addApiHost(io(state), "acct")
    await removeApiHost(io(state))
    expect(state.records.get(REHEARSAL.apiHost)).toEqual([])
    expect(state.records.get(`_acme-challenge.${REHEARSAL.apiHost}`)).toEqual([])
    expect(state.rules).toEqual([{ id: "theirs", ref: "codevisor_edge_secret" }])
    expect(state.certificate).toBe(false)
  })
})
