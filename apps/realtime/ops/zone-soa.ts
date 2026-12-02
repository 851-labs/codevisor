import { randomUUID } from "node:crypto"
import { Resolver } from "node:dns/promises"

import { z } from "zod"

import type { CloudflareApi } from "./cloudflare.js"
import { askNameserver, NXDOMAIN, RECORD_TYPE, type DnsReply } from "./dns-query.js"

export interface Nameserver {
  readonly name: string
  readonly address: string
}

export interface NegativeTtlIo {
  readonly api: CloudflareApi
  readonly zone: string
  readonly nameservers: () => Promise<ReadonlyArray<Nameserver>>
  readonly ask: (address: string, name: string, type: number) => Promise<DnsReply>
  readonly log: (line: string) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
  readonly confirmTimeoutMs?: number
}

const Identified = z.object({ id: z.string() })
const Soa = z.looseObject({ min_ttl: z.number() })
const Settings = z.looseObject({ soa: Soa })

type Settings = z.infer<typeof Settings>

export const MIN_NEGATIVE_TTL = 60
export const MAX_NEGATIVE_TTL = 86_400

export const setNegativeTtl = async (io: NegativeTtlIo, seconds: number): Promise<void> => {
  if (!Number.isInteger(seconds) || seconds < MIN_NEGATIVE_TTL || seconds > MAX_NEGATIVE_TTL) {
    throw new Error(
      `--seconds must be a whole number from ${MIN_NEGATIVE_TTL} to ${MAX_NEGATIVE_TTL}`
    )
  }
  const zones = await io.api.get(`/zones?name=${io.zone}`, z.array(Identified))
  if (zones[0] === undefined) throw new Error(`No Cloudflare zone ${io.zone}`)
  const path = `/zones/${zones[0].id}/dns_settings`

  const before = await io.api.get(path, Settings)
  io.log(`before: soa ${canonical(before.soa)}`)
  const soa = { ...before.soa, min_ttl: seconds }
  if (before.soa.min_ttl === seconds) {
    io.log(`soa.min_ttl is already ${seconds}; nothing to change`)
  } else {
    await io.api.patch(path, z.unknown(), { soa })
    io.log(`sent: PATCH ${path.replace(zones[0].id, "<zone>")} { soa: ${canonical(soa)} }`)
  }

  const after = await io.api.get(path, Settings)
  io.log(`after: soa ${canonical(after.soa)}`)
  if (canonical(after.soa) !== canonical(soa)) {
    throw new Error(
      `Cloudflare's soa reads back as ${canonical(after.soa)}, expected ${canonical(soa)}`
    )
  }
  if (canonical(withoutSoa(after)) !== canonical(withoutSoa(before))) {
    throw new Error(
      `Another DNS setting changed: before ${canonical(withoutSoa(before))}, after ${canonical(withoutSoa(after))}`
    )
  }
  io.log("read back: soa.min_ttl changed and nothing else")
  await confirmOnNameservers(io, seconds)
}

const confirmOnNameservers = async (io: NegativeTtlIo, seconds: number): Promise<void> => {
  const nameservers = await io.nameservers()
  if (nameservers.length === 0) throw new Error(`No nameservers found for ${io.zone}`)
  const deadline = io.now() + (io.confirmTimeoutMs ?? 600_000)
  const pending = new Set(nameservers.map((server) => server.name))
  const last = new Map<string, string>()
  while (pending.size > 0) {
    for (const server of nameservers.filter((candidate) => pending.has(candidate.name))) {
      const seen = await nameserverState(io, server, seconds).catch((cause: unknown) => ({
        line: `error ${String(cause)}`,
        done: false
      }))
      if (last.get(server.name) !== seen.line) {
        io.log(`${server.name} (${server.address}): ${seen.line}`)
        last.set(server.name, seen.line)
      }
      if (seen.done) pending.delete(server.name)
    }
    if (pending.size === 0) break
    if (io.now() >= deadline) {
      const waiting = [...pending].map((name) => `${name}: ${last.get(name) ?? "no answer"}`)
      throw new Error(`Not yet served by every nameserver: ${waiting.join("; ")}`)
    }
    await io.sleep(5_000)
  }
  io.log(
    `confirmed: every nameserver serves SOA minimum ${seconds} and returns it for a missing name`
  )
}

const nameserverState = async (
  io: NegativeTtlIo,
  server: Nameserver,
  seconds: number
): Promise<{ readonly line: string; readonly done: boolean }> => {
  const zoneSoa = (await io.ask(server.address, io.zone, RECORD_TYPE.SOA)).soa.find(
    (record) => record.section === "answer"
  )
  const missing = `negative-ttl-check-${randomUUID().slice(0, 8)}.${io.zone}`
  const reply = await io.ask(server.address, missing, RECORD_TYPE.A)
  const authority = reply.soa.find((record) => record.section === "authority")
  const rcode = reply.rcode === NXDOMAIN ? "NXDOMAIN" : `rcode ${reply.rcode}`
  return {
    line: `zone SOA minimum ${zoneSoa?.minimum ?? "none"}; missing name ${rcode}, SOA minimum ${authority?.minimum ?? "none"}, SOA TTL ${authority?.ttl ?? "none"}`,
    done: zoneSoa?.minimum === seconds && reply.rcode === NXDOMAIN && authority?.minimum === seconds
  }
}

export const authoritativeNameservers = async (zone: string): Promise<Nameserver[]> => {
  const system = new Resolver()
  const names = await system.resolveNs(zone)
  const servers = await Promise.all(
    names.map(async (name) => ({ name, address: (await system.resolve4(name))[0]! }))
  )
  return servers.toSorted((first, second) => first.name.localeCompare(second.name))
}

const withoutSoa = (settings: Settings): Record<string, unknown> =>
  Object.fromEntries(Object.entries(settings).filter(([key]) => key !== "soa"))

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([first], [second]) => first.localeCompare(second))
        )
      : inner
  )

export const askAuthoritative = (address: string, name: string, type: number): Promise<DnsReply> =>
  askNameserver(address, name, type)
