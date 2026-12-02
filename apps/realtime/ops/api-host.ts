import { randomBytes } from "node:crypto"

import { z } from "zod"

import { CloudflareError, type CloudflareApi } from "./cloudflare.js"
import { field, servedByNodeCloud, untilLive } from "./live.js"
import type { DnsRecord, ProbeResult, Target } from "./model.js"

export interface AcmeChallenge {
  readonly name: string
  readonly target: string
}

export interface ApiHostFly {
  readonly addCertificate: () => Promise<AcmeChallenge>
  readonly servesCertificate: () => Promise<boolean>
  readonly removeCertificate: () => Promise<void>
  readonly setEdgeSecret: (secret: string) => Promise<void>
}

export interface ApiHostIo {
  readonly target: Target
  readonly api: CloudflareApi
  readonly fly: ApiHostFly
  readonly published: (host: string) => Promise<boolean>
  readonly pinned: (path: string) => Promise<ProbeResult>
  readonly advertised: () => Promise<boolean>
  readonly log: (line: string) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}

const Identified = z.object({ id: z.string() })
const Record = z.object({
  id: z.string(),
  type: z.string(),
  content: z.string(),
  proxied: z.boolean().default(false)
})
const Ruleset = z.object({
  id: z.string(),
  rules: z
    .array(z.object({ id: z.string(), ref: z.string().optional() }))
    .nullish()
    .transform((rules) => rules ?? [])
})
const WorkerDomain = z.object({ hostname: z.string(), service: z.string() })

const edgePhase = "http_request_late_transform"

export const edgeRuleRef = (host: string): string =>
  `codevisor_edge_secret_${host.replaceAll(/[^a-z0-9]/g, "_")}`

export const addApiHost = async (io: ApiHostIo, accountId: string): Promise<void> => {
  const { apiHost, flyOrigin } = io.target
  const zone = await zoneId(io)
  const acmeName = `_acme-challenge.${apiHost}`

  const existing = await records(io, zone, apiHost)
  const domains = await io.api.get(
    `/accounts/${accountId}/workers/domains?hostname=${apiHost}`,
    z.array(WorkerDomain)
  )
  const toFly = existing.length === 1 && isFlyRecord(existing[0]!, flyOrigin)
  if (domains.some((domain) => domain.hostname === apiHost)) {
    throw new Error(`${apiHost} is a Worker custom domain; refusing`)
  }
  if (existing.length > 0 && !toFly) {
    throw new Error(`${apiHost} already has DNS records (${describe(existing)}); refusing`)
  }

  const challenge = await io.fly.addCertificate()
  if (challenge.name !== acmeName) {
    throw new Error(`Fly asked for ${challenge.name}, expected ${acmeName}; refusing`)
  }
  const acme = await records(io, zone, acmeName)
  if (acme.some((record) => !(record.type === "CNAME" && record.content === challenge.target))) {
    throw new Error(`${acmeName} already has other records (${describe(acme)}); refusing`)
  }
  if (acme.length === 0) {
    await io.api.post(`/zones/${zone}/dns_records`, Identified, {
      type: "CNAME",
      name: acmeName,
      content: challenge.target,
      proxied: false,
      ttl: 60
    })
    io.log(`dns: ${acmeName} → ${challenge.target} (DNS only, for Fly's certificate)`)
  }
  await untilLive(io, {
    what: `Fly's certificate for ${apiHost}`,
    check: () => io.fly.servesCertificate(),
    timeoutMs: 15 * 60_000,
    consecutive: 1
  })

  await ensureEdgeRule(io, zone)

  if (!toFly) {
    await io.api.post(`/zones/${zone}/dns_records`, Identified, {
      type: "CNAME",
      name: apiHost,
      content: flyOrigin,
      proxied: true,
      ttl: 1
    })
    io.log(`dns: ${apiHost} → ${flyOrigin} (proxied, new record)`)
  }
  await untilLive(io, {
    what: `${apiHost} published by Cloudflare's nameservers (not advertised to any client yet)`,
    check: () => io.published(apiHost),
    timeoutMs: 15 * 60_000,
    consecutive: 1
  })
  await untilLive(io, {
    what: `the Node cloud behind ${apiHost}, trusting Cloudflare's client address`,
    check: async () => {
      const health = await io.pinned("/health")
      const edge = await io.pinned("/health/edge")
      io.log(
        `pinned checks: /health ${health.status}; /health/edge ${edge.status} ${JSON.stringify(edge.body)}`
      )
      return (
        servedByNodeCloud(health) &&
        field(edge.body, "edge") === true &&
        field(edge.body, "via") === "edge" &&
        typeof field(edge.body, "client") === "string"
      )
    },
    timeoutMs: 5 * 60_000
  })
  io.log(`${apiHost} serves the Node cloud; nothing advertises it yet`)
}

export const removeApiHost = async (io: ApiHostIo): Promise<void> => {
  const { apiHost, flyOrigin } = io.target
  if (await io.advertised()) {
    throw new Error(
      `Discovery advertises ${apiHost}; clients may be using it, refusing to remove it`
    )
  }
  const zone = await zoneId(io)
  for (const record of await records(io, zone, apiHost)) {
    if (!isFlyRecord(record, flyOrigin)) {
      throw new Error(
        `${apiHost} has a record this action didn't create (${describe([record])}); refusing`
      )
    }
    await io.api.delete(`/zones/${zone}/dns_records/${record.id}`)
    io.log(`dns: deleted ${apiHost} → ${record.content}`)
  }
  for (const record of await records(io, zone, `_acme-challenge.${apiHost}`)) {
    await io.api.delete(`/zones/${zone}/dns_records/${record.id}`)
    io.log(`dns: deleted _acme-challenge.${apiHost}`)
  }
  const ruleset = await entrypoint(io, zone)
  const rule = ruleset?.rules.find((candidate) => candidate.ref === edgeRuleRef(apiHost))
  if (ruleset !== undefined && rule !== undefined) {
    await io.api.delete(`/zones/${zone}/rulesets/${ruleset.id}/rules/${rule.id}`)
    io.log(`zone: deleted header rule ${edgeRuleRef(apiHost)}`)
  }
  await io.fly.removeCertificate()
  io.log(`removed ${apiHost}`)
}

const ensureEdgeRule = async (io: ApiHostIo, zone: string): Promise<void> => {
  const { apiHost } = io.target
  const ref = edgeRuleRef(apiHost)
  const ruleset = await entrypoint(io, zone)
  if (ruleset?.rules.some((rule) => rule.ref === ref)) {
    io.log(`zone: header rule ${ref} already exists`)
    return
  }
  const secret = randomBytes(32).toString("hex")
  await io.fly.setEdgeSecret(secret)
  const rule = {
    ref,
    description: `Codevisor cloud: prove a request to ${apiHost} came through this zone`,
    expression: `(http.host eq "${apiHost}")`,
    action: "rewrite",
    action_parameters: { headers: { "x-codevisor-edge": { operation: "set", value: secret } } },
    enabled: true
  }
  if (ruleset === undefined) {
    await io.api.put(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, z.unknown(), {
      rules: [rule]
    })
  } else {
    await io.api.post(`/zones/${zone}/rulesets/${ruleset.id}/rules`, z.unknown(), rule)
  }
  io.log(`zone: added header rule ${ref} for ${apiHost} only; Fly's EDGE_SECRET matches it`)
}

const entrypoint = async (io: ApiHostIo, zone: string) =>
  io.api
    .get(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, Ruleset)
    .catch((cause: unknown) => {
      if (cause instanceof CloudflareError && cause.status === 404) return undefined
      throw cause
    })

const zoneId = async (io: ApiHostIo): Promise<string> => {
  const zones = await io.api.get(`/zones?name=${io.target.zone}`, z.array(Identified))
  if (zones[0] === undefined) throw new Error(`No Cloudflare zone ${io.target.zone}`)
  return zones[0].id
}

const records = (io: ApiHostIo, zone: string, name: string): Promise<DnsRecord[]> =>
  io.api.get(`/zones/${zone}/dns_records?name=${name}`, z.array(Record))

const isFlyRecord = (record: DnsRecord, flyOrigin: string): boolean =>
  record.type === "CNAME" && record.content === flyOrigin && record.proxied

const describe = (found: ReadonlyArray<DnsRecord>): string =>
  found.map((record) => `${record.type} → ${record.content}`).join(", ")
