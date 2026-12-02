import {
  field,
  servedByCombinedWorker,
  servedByNodeCloud,
  servedByRealtime,
  untilLive
} from "./live.js"
import {
  CUTOVER,
  REQUIRED_FLY_SECRETS,
  type DnsRecord,
  type Infra,
  type Topology
} from "./model.js"

export interface Preflight {
  readonly topology: Topology
  readonly activeVersions: ReadonlyArray<string>
}

export const topology = async (infra: Infra): Promise<Topology> => {
  const domain = await infra.edge.customDomainId()
  const records = await infra.edge.hostRecords()
  infra.log(`${CUTOVER.host} DNS records: ${records.map(describeRecord).join(", ") || "none"}`)
  const toFly = records.some(isFlyRecord)
  if (domain !== undefined && !toFly) return "combined"
  if (domain === undefined && toFly && records.every(isFlyRecord)) return "split"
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
    healthProblem(await infra.probe.flyOrigin("/health"))
  )
  await check("Fly holds the cloud's secrets", async () =>
    secretsProblem(await infra.fly.secretNames(), strict)
  )
  if (strict) {
    await check(`Fly serves a valid certificate for ${CUTOVER.host}`, async () =>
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
    { ...realtimeVars, FORWARD_UNMATCHED_TO: `https://${CUTOVER.flyOrigin}` },
    `cutover from ${combined}`
  )
  infra.log(`uploaded realtime version ${realtime} (not deployed); rollback target is ${combined}`)
  return realtime
}

export const switchOver = async (
  infra: Infra,
  routePatterns: ReadonlyArray<string>
): Promise<void> => {
  const state = await preflight(infra, true)
  if (state.topology !== "combined")
    throw new Error(`Switch expects the combined topology, found ${state.topology}`)
  const realtime = await preparedRealtimeVersion(infra, singleVersion(state.activeVersions))

  await infra.versions.deploy(realtime, "cutover: realtime takes the Worker")
  await untilLive(infra, {
    what: `realtime version ${realtime} on ${CUTOVER.host}`,
    check: async () => servedByRealtime(realtime)(await infra.probe.host("/internal/health"))
  })
  infra.log(`edge secret through the Worker's fallback: ${await edgeSeen(infra)}`)
  await addMissingRoutes(infra, routePatterns)
  await pointHostAtFly(infra)
  await untilLive(infra, {
    what: `the Node cloud behind ${CUTOVER.host} and realtime on its paths`,
    check: async () =>
      servedByNodeCloud(await infra.probe.host("/health")) &&
      servedByRealtime(realtime)(await infra.probe.host("/internal/health")) &&
      (await infra.probe.host("/connect")).status === 426
  })
  await untilLive(infra, {
    what: `Fly receiving ${CUTOVER.host}'s requests with the edge secret (if this times out, run rollback: sign-in rate limits would see Cloudflare's IPs)`,
    check: async () => (await edgeSeen(infra)) === true,
    timeoutMs: 60_000
  })
  infra.log(`switched; to roll back run: cutover rollback (back to ${await rollbackTarget(infra)})`)
}

export const rollback = async (
  infra: Infra,
  routePatterns: ReadonlyArray<string>,
  explicitTarget?: string
): Promise<void> => {
  const target = explicitTarget ?? (await rollbackTarget(infra))
  await infra.versions.deploy(target, "cutover rollback: combined Worker")
  await untilLive(infra, {
    what: `combined version ${target} on the Worker`,
    check: async () => (await infra.probe.host("/internal/health")).status === 404
  })
  await pointHostAtWorker(infra)
  await removeRoutes(infra, routePatterns)
  await untilLive(infra, {
    what: `the combined Worker serving all of ${CUTOVER.host}`,
    check: async () => servedByCombinedWorker(await infra.probe.host("/health"))
  })
  infra.log("rolled back to the combined Worker")
}

const edgeSeen = async (infra: Infra): Promise<boolean | "unknown"> => {
  const result = await infra.probe.host("/health/edge")
  const seen = field(result.body, "edge")
  return typeof seen === "boolean" ? seen : "unknown"
}

const passes = async (run: () => Promise<void>): Promise<undefined> => {
  await run()
  return undefined
}

const isFlyRecord = (record: DnsRecord): boolean =>
  record.type === "CNAME" && record.content === CUTOVER.flyOrigin && record.proxied

const describeRecord = (record: DnsRecord): string =>
  `${record.type} → ${record.content}${record.proxied ? " (proxied)" : ""}`

const sslProblem = (mode: string): string | undefined =>
  mode === "full" || mode === "strict"
    ? undefined
    : `SSL mode is "${mode}"; Fly redirects HTTP to HTTPS`

const healthProblem = (result: { status: number; body: unknown }): string | undefined =>
  servedByNodeCloud(result)
    ? undefined
    : `https://${CUTOVER.flyOrigin}/health answered ${result.status}`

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
    infra.log(`certificate: Fly already serves ${CUTOVER.host}`)
    return
  }
  const challenge = await infra.fly.certificateChallenge()
  await infra.edge.ensureDnsOnlyCname(challenge.name, challenge.target)
  await untilLive(infra, {
    what: `Fly's certificate for ${CUTOVER.host}`,
    check: () => infra.fly.servesHostCertificate(),
    timeoutMs: 10 * 60 * 1000,
    consecutive: 1
  })
}

const preparedRealtimeVersion = async (infra: Infra, combined: string): Promise<string> => {
  const realtime = await infra.versions.latestTagged(CUTOVER.versionTag)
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
  if (match === null) throw new Error(`The active version ${active} doesn't name a rollback target`)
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

const pointHostAtFly = async (infra: Infra): Promise<void> => {
  const domain = await infra.edge.customDomainId()
  if (domain !== undefined) await infra.edge.detachCustomDomain(domain)
  try {
    await clearHostRecords(infra)
    await infra.edge.createOriginRecord()
  } catch (cause) {
    await infra.edge.attachCustomDomain()
    throw new Error(
      `Couldn't point ${CUTOVER.host} at Fly, so the Worker's custom domain is back`,
      { cause }
    )
  }
}

const clearHostRecords = async (infra: Infra): Promise<void> => {
  await untilLive(infra, {
    what: `the custom domain's DNS record for ${CUTOVER.host} to go`,
    check: async () => (await infra.edge.hostRecords()).length === 0,
    timeoutMs: 10_000,
    consecutive: 1
  }).catch(async () => {
    for (const record of await infra.edge.hostRecords()) await infra.edge.deleteRecord(record.id)
  })
}

const pointHostAtWorker = async (infra: Infra): Promise<void> => {
  const records = await infra.edge.hostRecords()
  for (const record of records) await infra.edge.deleteRecord(record.id)
  if ((await infra.edge.customDomainId()) !== undefined) return
  try {
    await infra.edge.attachCustomDomain()
  } catch (cause) {
    if (records.some(isFlyRecord)) await infra.edge.createOriginRecord()
    throw new Error(`Couldn't reattach the custom domain, so ${CUTOVER.host} points at Fly again`, {
      cause
    })
  }
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
