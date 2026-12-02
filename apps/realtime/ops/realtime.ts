import {
  field,
  servedByCombinedWorker,
  servedByNodeCloud,
  servedByRealtime,
  untilLive
} from "./live.js"
import type { DnsRecord, Infra, ProbeResult, Served } from "./model.js"

export interface DeployPlan {
  readonly expect: Served
  readonly config: Readonly<Record<string, unknown>>
  readonly secrets: Readonly<Record<string, string>>
  readonly strict: boolean
  readonly hosts: ReadonlyArray<string>
}

export interface Snapshot {
  readonly previous: string
  readonly records: ReadonlyArray<DnsRecord> | undefined
  readonly fresh: ReadonlyArray<string>
}

export const served = async (infra: Pick<Infra, "probe">): Promise<Served> => {
  const health = await infra.probe.host("/health")
  if (servedByCombinedWorker(health)) return "combined"
  if (health.status === 200 && field(health.body, "service") === "realtime") return "realtime"
  return "unknown"
}

export const preflight = async (infra: Infra, plan: DeployPlan): Promise<Snapshot> => {
  const { target } = infra
  const problems: string[] = []
  const check = async (what: string, run: () => Promise<string | undefined>) => {
    const problem = await run().catch((cause: unknown) => messageOf(cause))
    infra.log(
      `${problem === undefined ? "ok" : "PROBLEM"}: ${what}${problem === undefined ? "" : ` (${problem})`}`
    )
    if (problem !== undefined) problems.push(`${what}: ${problem}`)
  }
  await check(`${target.host} is served by the ${plan.expect} Worker`, async () => {
    const now = await served(infra)
    return now === plan.expect ? undefined : `it's ${now}`
  })
  await check(`the Node cloud answers on ${target.flyOrigin}`, async () =>
    servedByNodeCloud(await infra.probe.flyOrigin("/health")) ? undefined : "no Node cloud health"
  )
  await check("Fly trusts the Worker's forwarded client address", async () => {
    const secret = plan.secrets.FORWARD_SECRET ?? ""
    if (secret === "") return "FORWARD_SECRET isn't set for the deploy"
    const answer = await infra.probe.flyOrigin("/health/edge", {
      "x-codevisor-forward": secret,
      "x-codevisor-client-ip": documentationAddress
    })
    return trustedThroughWorker(answer, documentationAddress)
      ? undefined
      : `Fly answered ${describe(answer)}; is FORWARD_SECRET the same on Fly?`
  })
  if (plan.strict) {
    await check(`${target.host} is a custom domain of ${target.script}`, async () => {
      const service = await infra.edge.customDomainService()
      return service === target.script ? undefined : `it belongs to ${service ?? "nothing"}`
    })
  }
  await check(`the deploy keeps every custom domain ${target.script} has`, async () => {
    const dropped = (await infra.edge.attachedDomains())
      .map((domain) => domain.hostname)
      .filter((hostname) => !plan.hosts.includes(hostname))
    return dropped.length === 0
      ? undefined
      : `wrangler.jsonc doesn't list ${dropped.join(", ")}, so the deploy would detach it and delete its DNS record; detach it on purpose with detach-hostname instead`
  })
  const fresh: string[] = []
  for (const host of plan.hosts.filter((name) => name !== target.host)) {
    await check(`${host} is ${target.script}'s or a new name with no DNS records`, async () => {
      const service = await infra.edge.customDomainService(host)
      if (service === target.script) return undefined
      if (service !== undefined) return `it's a custom domain of ${service}`
      const existing = await infra.edge.hostRecords(host)
      if (existing.length > 0) {
        return `it has DNS records (${describeRecords(existing)}) that the deploy would replace`
      }
      fresh.push(host)
      return undefined
    })
  }
  const active = await infra.workers.active()
  if (active.length !== 1)
    problems.push(`expected one active Worker version, found ${active.length}`)
  const records = await infra.edge.hostRecords().catch((cause: unknown) => {
    if (plan.strict) problems.push(`reading ${target.host}'s DNS records: ${messageOf(cause)}`)
    return undefined
  })
  infra.log(`active version: ${active.join(", ")}; DNS: ${describeRecords(records)}`)
  if (problems.length > 0) throw new Error(`Preflight failed:\n- ${problems.join("\n- ")}`)
  if (fresh.length > 0) infra.log(`new hostnames this deploy attaches: ${fresh.join(", ")}`)
  return { previous: active[0]!, records, fresh }
}

export const deployRealtime = async (infra: Infra, plan: DeployPlan): Promise<string> => {
  const snapshot = await preflight(infra, plan)
  const version = await infra.workers.deploy({ config: plan.config, secrets: plan.secrets })
  infra.log(`deployed realtime version ${version}; previous version ${snapshot.previous}`)
  try {
    if (infra.fault === "after-deploy") throw new Error("injected failure after-deploy")
    await verifyRealtime(infra, version)
  } catch (cause) {
    infra.log(`FAILED: ${messageOf(cause)}; rolling back to ${snapshot.previous}`)
    await rollback(infra, snapshot.previous, snapshot)
    throw new Error(
      `Deploying ${version} failed (${messageOf(cause)}) and was rolled back to ${snapshot.previous}`,
      {
        cause
      }
    )
  }
  await confirmDnsUntouched(infra, snapshot)
  for (const host of snapshot.fresh) {
    await untilLive(infra, {
      what: `${host} published by Cloudflare's nameservers (not advertised to any client yet)`,
      check: () => infra.published(host),
      timeoutMs: 5 * 60_000,
      consecutive: 1
    })
  }
  await measureHop(infra, 20)
  infra.log(
    `live: realtime version ${version} on ${infra.target.host}; roll back with --to ${snapshot.previous}`
  )
  return version
}

export const rollback = async (
  infra: Infra,
  version: string,
  snapshot?: Snapshot
): Promise<void> => {
  const { host } = infra.target
  await infra.workers.activate(version, "rollback")
  await untilLive(infra, {
    what: `version ${version} active at 100% according to Cloudflare`,
    check: async () => {
      const active = await infra.workers.active()
      return active.length === 1 && active[0] === version
    },
    timeoutMs: 60_000,
    consecutive: 1
  })
  await untilLive(infra, {
    what: `version ${version} answering on ${host}`,
    check: async () => {
      const health = await infra.probe.host("/health")
      return servedByCombinedWorker(health) || servedByRealtime(version)(health)
    }
  })
  if (snapshot !== undefined) await confirmDnsUntouched(infra, snapshot)
  infra.log(`rolled back: ${host} runs version ${version}`)
}

export const measureHop = async (infra: Infra, samples: number): Promise<void> => {
  const path = "/.well-known/codevisor"
  const through: number[] = []
  const direct: number[] = []
  const worker: number[] = []
  for (let sample = 0; sample < samples; sample += 1) {
    const started = infra.now()
    const forwarded = await infra.probe.host(path)
    through.push(infra.now() - started)
    if (forwarded.timing !== undefined) worker.push(forwarded.timing)
    const directStarted = infra.now()
    await infra.probe.flyOrigin(path)
    direct.push(infra.now() - directStarted)
  }
  infra.log(
    `hop: ${path} through ${infra.target.host} p50 ${percentile(through, 50)} ms, p95 ${percentile(through, 95)} ms; direct to Fly p50 ${percentile(direct, 50)} ms, p95 ${percentile(direct, 95)} ms; Worker→Fly p50 ${percentile(worker, 50)} ms, p95 ${percentile(worker, 95)} ms`
  )
}

const verifyRealtime = async (infra: Infra, version: string): Promise<void> => {
  await untilLive(infra, {
    what: `realtime version ${version} on ${infra.target.host}`,
    check: async () => servedByRealtime(version)(await infra.probe.host("/internal/health"))
  })
  await untilLive(infra, {
    what: `cloud paths forwarded to Fly with the client's address trusted`,
    check: async () => {
      const edge = await probeOrError(infra, "/health/edge")
      const discovery = await probeOrError(infra, "/.well-known/codevisor")
      const session = await probeOrError(infra, "/api/auth/get-session")
      const socket = await probeOrError(infra, "/connect")
      infra.log(
        `checks: /health/edge ${describe(edge)}; discovery ${describe(discovery)}; get-session ${describe(session)}; /connect ${describe(socket)}`
      )
      return (
        trustedThroughWorker(edge) &&
        discovery.status === 200 &&
        session.status === 200 &&
        socket.status === 426
      )
    },
    timeoutMs: 60_000
  })
}

const probeOrError = (infra: Infra, path: string): Promise<ProbeResult> => {
  const started = infra.now()
  return infra.probe.host(path).catch((cause: unknown) => ({
    status: 0,
    body: `failed after ${infra.now() - started} ms: ${messageOf(cause)}`
  }))
}

const confirmDnsUntouched = async (infra: Infra, snapshot: Snapshot): Promise<void> => {
  if (snapshot.records === undefined) return
  const now = await infra.edge.hostRecords()
  if (describeRecords(now) !== describeRecords(snapshot.records)) {
    throw new Error(
      `${infra.target.host}'s DNS changed: was ${describeRecords(snapshot.records)}, now ${describeRecords(now)}`
    )
  }
  infra.log(`DNS unchanged: ${describeRecords(now)}`)
}

const trustedThroughWorker = (answer: ProbeResult, client?: string): boolean =>
  answer.status === 200 &&
  field(answer.body, "edge") === true &&
  field(answer.body, "via") === "worker" &&
  typeof field(answer.body, "client") === "string" &&
  (client === undefined || field(answer.body, "client") === client)

const describe = (answer: ProbeResult): string =>
  `${answer.status} ${typeof answer.body === "string" ? answer.body.slice(0, 120) : JSON.stringify(answer.body)}`

const describeRecords = (records: ReadonlyArray<DnsRecord> | undefined): string =>
  records === undefined
    ? "unread"
    : records
        .map(
          (record) =>
            `${record.id} ${record.type} ${record.content}${record.proxied ? " proxied" : ""}`
        )
        .toSorted()
        .join(", ") || "none"

const percentile = (values: ReadonlyArray<number>, rank: number): number | "n/a" => {
  if (values.length === 0) return "n/a"
  const sorted = values.toSorted((first, second) => first - second)
  return sorted[Math.min(sorted.length - 1, Math.floor((rank / 100) * sorted.length))]!
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const documentationAddress = "192.0.2.1"

export const detachHostname = async (
  infra: Infra,
  hostname: string,
  advertised: () => Promise<boolean>
): Promise<void> => {
  if (hostname === infra.target.host) throw new Error(`${hostname} is the main hostname; refusing`)
  if (await advertised()) {
    throw new Error(
      `Discovery advertises ${hostname}; clients may be using it, refusing to detach it`
    )
  }
  const domain = (await infra.edge.attachedDomains()).find(
    (attached) => attached.hostname === hostname
  )
  if (domain === undefined) {
    infra.log(`${hostname} isn't attached to ${infra.target.script}`)
    return
  }
  await infra.edge.detachDomain(domain.id)
  infra.log(`detached ${hostname} from ${infra.target.script}; remove it from wrangler.jsonc next`)
}
