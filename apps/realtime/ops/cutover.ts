import { isFlyRecord, moveHostToFly, restoreCustomDomain } from "./host.js"
import {
  field,
  servedByCombinedWorker,
  servedByNodeCloud,
  servedByRealtime,
  untilLive
} from "./live.js"
import {
  REQUIRED_FLY_SECRETS,
  type DnsRecord,
  type Infra,
  type ProbeResult,
  type Topology
} from "./model.js"

export interface Preflight {
  readonly topology: Topology
  readonly activeVersions: ReadonlyArray<string>
}

export const topology = async (infra: Infra): Promise<Topology> => {
  const domain = await infra.edge.customDomainId()
  const records = await infra.edge.hostRecords()
  infra.log(`${infra.target.host} DNS records: ${records.map(describeRecord).join(", ") || "none"}`)
  const fly = (record: DnsRecord) => isFlyRecord(infra, record)
  const toFly = records.some(fly)
  if (domain !== undefined && !toFly) return "combined"
  if (domain === undefined && toFly && records.every(fly)) return "split"
  return "mixed"
}

export const servedTopology = async (infra: Pick<Infra, "probe">): Promise<Topology> => {
  const health = await infra.probe.host("/health")
  if (servedByNodeCloud(health)) return "split"
  if (servedByCombinedWorker(health)) return "combined"
  return "mixed"
}

export const preflight = async (infra: Infra, strict: boolean): Promise<Preflight> => {
  const problems: string[] = []
  const check = async (what: string, run: () => Promise<string | undefined>) => {
    const problem = await run().catch((cause: unknown) => `${what}: ${messageOf(cause)}`)
    infra.log(`${problem === undefined ? "ok" : "PROBLEM"}: ${what}`)
    if (problem !== undefined) problems.push(problem)
  }
  await check("Cloudflare token works", () => passes(infra.edge.verify))
  await check("Cloudflare token can change DNS, routes and Worker domains", () =>
    passes(infra.edge.checkWrites)
  )
  await check("zone SSL mode is Full or Full (strict)", async () =>
    sslProblem(await infra.edge.sslMode())
  )
  await check("the Node cloud answers on Fly", async () =>
    healthProblem(infra, await infra.probe.flyOrigin("/health"))
  )
  await check("Fly holds the cloud's secrets", async () =>
    secretsProblem(await infra.fly.secretNames(), strict)
  )
  if (strict) {
    await check(`Fly serves a valid certificate for ${infra.target.host}`, async () =>
      (await infra.fly.servesHostCertificate()) ? undefined : "no valid certificate yet"
    )
    await check("the edge secret header rule exists", async () =>
      (await infra.edge.hasEdgeSecretRule()) ? undefined : "missing; run prepare"
    )
  }
  const result = { topology: await topology(infra), activeVersions: await infra.versions.active() }
  infra.log(
    `topology: ${result.topology}; active Worker versions: ${result.activeVersions.join(", ")}`
  )
  if (problems.length > 0) throw new Error(`Preflight failed:\n- ${problems.join("\n- ")}`)
  return result
}

export const prepare = async (
  infra: Infra,
  realtimeVars: Readonly<Record<string, string>>
): Promise<string> => {
  const state = await preflight(infra, false)
  if (state.topology !== "combined")
    throw new Error(`Prepare expects the combined topology, found ${state.topology}`)
  const combined = singleVersion(state.activeVersions)

  await infra.edge.enableVisitorLocation()
  await ensureEdgeSecret(infra)
  await ensureCertificate(infra)
  const realtime = await infra.versions.upload(
    { ...realtimeVars, FORWARD_UNMATCHED_TO: `https://${infra.target.flyOrigin}` },
    `cutover from ${combined}`
  )
  infra.log(`uploaded realtime version ${realtime} (not deployed); rollback target is ${combined}`)
  return realtime
}

export const switchOver = async (
  infra: Infra,
  routePatterns: ReadonlyArray<string>
): Promise<void> => {
  const { host } = infra.target
  const state = await preflight(infra, true)
  if (state.topology !== "combined")
    throw new Error(`Switch expects the combined topology, found ${state.topology}`)
  const combined = singleVersion(state.activeVersions)
  const realtime = await preparedRealtimeVersion(infra, combined)

  await infra.versions.deploy(realtime, "cutover: realtime takes the Worker")
  await untilActive(infra, realtime)
  await untilLive(infra, {
    what: `realtime version ${realtime} on ${host}`,
    check: async () => servedByRealtime(realtime)(await infra.probe.host("/internal/health"))
  })
  infra.log(`edge secret through the Worker's fallback: ${await edgeSeen(infra)}`)
  await addMissingRoutes(infra, routePatterns)
  await moveHostToFly(infra, () =>
    untilLive(infra, {
      what: `the Node cloud behind ${host} and realtime on its paths`,
      check: async () =>
        servedByNodeCloud(await infra.probe.host("/health")) &&
        servedByRealtime(realtime)(await infra.probe.host("/internal/health")) &&
        (await infra.probe.host("/connect")).status === 426
    })
  )
  await untilLive(infra, {
    what: `Fly receiving ${host}'s requests with the edge secret (if this times out, run rollback: sign-in rate limits would see Cloudflare's IPs)`,
    check: async () => (await edgeSeen(infra)) === "true",
    timeoutMs: 60_000
  })
  infra.log(`switched; to roll back run: cutover rollback (back to ${combined})`)
}

export const rollback = async (
  infra: Infra,
  routePatterns: ReadonlyArray<string>,
  explicitTarget?: string
): Promise<void> => {
  const { host } = infra.target
  const target = explicitTarget ?? (await rollbackTarget(infra))
  await restoreCustomDomain(infra)
  const active = await infra.versions.active()
  if (active.length !== 1 || active[0] !== target) {
    await infra.versions.deploy(target, "cutover rollback: combined Worker")
  }
  await untilActive(infra, target)
  await removeRoutes(infra, routePatterns)
  infra.log(`Cloudflare: ${host} is the custom domain of version ${target}, with no cutover routes`)
  await untilLive(infra, {
    what: `the combined Worker answering on ${host}`,
    check: async () => servedByCombinedWorker(await infra.probe.host("/health"))
  }).catch((cause: unknown) => {
    throw new Error(
      `Cloudflare is rolled back, but ${host} hasn't answered from the combined Worker yet; check its DNS from outside (resolvers may still cache a missing record)`,
      { cause }
    )
  })
  infra.log("rolled back to the combined Worker")
}

const untilActive = (infra: Infra, version: string): Promise<void> =>
  untilLive(infra, {
    what: `version ${version} active at 100% according to Cloudflare`,
    check: async () => {
      const active = await infra.versions.active()
      return active.length === 1 && active[0] === version
    },
    timeoutMs: 60_000,
    consecutive: 1
  })

const edgeSeen = async (infra: Infra): Promise<string> => {
  const result = await infra.probe.host("/health/edge")
  const seen = field(result.body, "edge")
  if (typeof seen === "boolean") return String(seen)
  const body = typeof result.body === "string" ? result.body : JSON.stringify(result.body)
  return `unknown (${result.status}: ${body.slice(0, 200)})`
}

const passes = async (run: () => Promise<void>): Promise<undefined> => {
  await run()
  return undefined
}

const describeRecord = (record: DnsRecord): string =>
  `${record.type} → ${record.content}${record.proxied ? " (proxied)" : ""}`

const sslProblem = (mode: string): string | undefined =>
  mode === "full" || mode === "strict"
    ? undefined
    : `SSL mode is "${mode}"; Fly redirects HTTP to HTTPS`

const healthProblem = (infra: Infra, result: ProbeResult): string | undefined =>
  servedByNodeCloud(result)
    ? undefined
    : `https://${infra.target.flyOrigin}/health answered ${result.status}`

const secretsProblem = (names: ReadonlyArray<string>, strict: boolean): string | undefined => {
  const needed = strict
    ? REQUIRED_FLY_SECRETS
    : REQUIRED_FLY_SECRETS.filter((name) => name !== "EDGE_SECRET")
  const missing = needed.filter((name) => !names.includes(name))
  return missing.length === 0 ? undefined : `missing ${missing.join(", ")}`
}

const singleVersion = (versions: ReadonlyArray<string>): string => {
  if (versions.length !== 1)
    throw new Error(`Expected one active Worker version, found ${versions.length}`)
  return versions[0]!
}

const ensureEdgeSecret = async (infra: Infra): Promise<void> => {
  const flyHasIt = (await infra.fly.secretNames()).includes("EDGE_SECRET")
  if (flyHasIt && (await infra.edge.hasEdgeSecretRule())) {
    infra.log("edge secret: already set on Fly and in the zone's header rule")
    return
  }
  const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")
  await infra.fly.stageSecret("EDGE_SECRET", secret)
  await infra.edge.setEdgeSecretRule(secret)
  await infra.fly.applySecrets()
  infra.log("edge secret: generated, staged on Fly, added to the zone's header rule, and applied")
}

const ensureCertificate = async (infra: Infra): Promise<void> => {
  if (await infra.fly.servesHostCertificate()) {
    infra.log(`certificate: Fly already serves ${infra.target.host}`)
    return
  }
  const challenge = await infra.fly.certificateChallenge()
  await infra.edge.ensureDnsOnlyCname(challenge.name, challenge.target)
  await untilLive(infra, {
    what: `Fly's certificate for ${infra.target.host}`,
    check: () => infra.fly.servesHostCertificate(),
    timeoutMs: 10 * 60 * 1000,
    consecutive: 1
  })
}

const preparedRealtimeVersion = async (infra: Infra, combined: string): Promise<string> => {
  const realtime = await infra.versions.latestTagged(infra.target.versionTag)
  if (realtime === undefined) throw new Error("No prepared realtime version; run prepare")
  if ((await infra.versions.message(realtime)) !== `cutover from ${combined}`) {
    throw new Error(
      `The prepared realtime version ${realtime} wasn't prepared from the active version ${combined}; run prepare again`
    )
  }
  return realtime
}

const rollbackTarget = async (infra: Infra): Promise<string> => {
  const active = singleVersion(await infra.versions.active())
  const match = /^cutover from (\S+)$/.exec(await infra.versions.message(active))
  if (match === null) {
    throw new Error(
      `The active version ${active} doesn't name a rollback target; pass --to <combined version id>`
    )
  }
  return match[1]!
}

const addMissingRoutes = async (infra: Infra, patterns: ReadonlyArray<string>): Promise<void> => {
  const existing = new Set((await infra.edge.routes()).map((route) => route.pattern))
  for (const pattern of patterns) if (!existing.has(pattern)) await infra.edge.createRoute(pattern)
}

const removeRoutes = async (infra: Infra, patterns: ReadonlyArray<string>): Promise<void> => {
  for (const route of await infra.edge.routes()) {
    if (patterns.includes(route.pattern)) await infra.edge.deleteRoute(route.id)
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
