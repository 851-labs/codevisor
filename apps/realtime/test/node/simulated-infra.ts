import {
  PRODUCTION,
  type DnsRecord,
  type Fault,
  type Infra,
  type ProbeResult,
  type Route,
  type Target
} from "../../ops/model.js"

export const ROUTE_PATTERNS = [
  "cloud.codevisor.dev/connect*",
  "cloud.codevisor.dev/i/*",
  "cloud.codevisor.dev/internal/*"
]

export const REHEARSAL: Target = {
  ...PRODUCTION,
  host: "cutover-test.codevisor.dev",
  script: "codevisor-cutover-rehearsal",
  flyApp: "codevisor-cutover-rehearsal",
  flyOrigin: "codevisor-cutover-rehearsal.fly.dev"
}

interface Version {
  readonly kind: "combined" | "realtime"
  readonly tag?: string
  readonly message: string
}

export interface Simulation {
  readonly target: Target
  readonly infra: Infra
  readonly state: {
    customDomain: boolean
    records: DnsRecord[]
    routes: Route[]
    versions: Map<string, Version>
    deployed: string
    served: string
    propagationProbes: number
    sslMode: string
    flySecrets: Set<string>
    flyEdgeSecret: string | undefined
    edgeRuleSecret: string | undefined
    hostCertificate: boolean
    originRecordFailures: number
    failWrites: boolean
    acmeRecords: Map<string, string>
    edgeRuleWorks: boolean
    customDomainRecord: boolean
    lingeringDomainRecord: number
    failAttaches: number
    fault: Fault | undefined
    dnsGaps: number[]
    flyHealthy: boolean
  }
  readonly events: string[]
}

const fly = (path: string, edge = false, healthy = true): ProbeResult => {
  if (path === "/health" && !healthy) return { status: 503, body: "unhealthy" }
  if (path === "/health")
    return { status: 200, body: { ok: true, service: "cloud", runtime: "node" } }
  if (path === "/health/edge") return { status: 200, body: { edge } }
  return { status: 404, body: "404 Not Found" }
}

export const simulation = (target: Target = PRODUCTION): Simulation => {
  const events: string[] = []
  const state: Simulation["state"] = {
    customDomain: true,
    records: [],
    routes: [],
    versions: new Map([["combined-1", { kind: "combined", message: "" }]]),
    deployed: "combined-1",
    served: "combined-1",
    propagationProbes: 2,
    sslMode: "full",
    flySecrets: new Set(["CLOUD_DATABASE_URL", "BETTER_AUTH_SECRET", "REALTIME_SIGNING_KEY"]),
    flyEdgeSecret: undefined,
    edgeRuleSecret: undefined,
    hostCertificate: false,
    originRecordFailures: 0,
    failWrites: false,
    acmeRecords: new Map(),
    edgeRuleWorks: true,
    customDomainRecord: true,
    lingeringDomainRecord: 0,
    failAttaches: 0,
    fault: undefined,
    dnsGaps: [],
    flyHealthy: true
  }
  let pendingProbes = 0
  let clock = 0
  let ids = 0
  let gapCalls: number | undefined
  let lingering = 0

  const servedVersion = (): Version => {
    if (state.served !== state.deployed && --pendingProbes <= 0) state.served = state.deployed
    return state.versions.get(state.served)!
  }
  const worker = (path: string): ProbeResult => {
    const version = servedVersion()
    if (path === "/connect") return { status: 426, body: { error: "websocket upgrade required" } }
    if (version.kind === "combined") {
      return path === "/health"
        ? { status: 200, body: { ok: true } }
        : { status: 404, body: "404 Not Found" }
    }
    if (path === "/internal/health" || path === "/health") {
      return { status: 200, body: { ok: true, service: "realtime", version: state.served } }
    }
    return fly(path, edgeArrives(), state.flyHealthy)
  }
  const edgeArrives = (): boolean => state.edgeRuleWorks && state.edgeRuleSecret !== undefined
  const routed = (path: string): boolean =>
    state.routes.some((route) =>
      path.startsWith(route.pattern.replace(target.host, "").replace(/\*$/, ""))
    )
  const resolves = (): boolean => state.customDomain || state.records.length > 0
  const host = (path: string): ProbeResult => {
    if (state.customDomain) return worker(path)
    if (state.records.some((record) => record.content === target.flyOrigin)) {
      return routed(path) ? worker(path) : fly(path, edgeArrives(), state.flyHealthy)
    }
    throw new Error(`getaddrinfo ENOTFOUND ${target.host}`)
  }
  const call = () => {
    if (gapCalls !== undefined) gapCalls += 1
  }
  const settleDns = () => {
    if (resolves() && gapCalls !== undefined) {
      state.dnsGaps.push(gapCalls)
      gapCalls = undefined
    }
    if (!resolves() && gapCalls === undefined) gapCalls = 0
  }
  const write = (event: string) => {
    if (state.failWrites) throw new Error("token lacks Zone DNS edit")
    events.push(event)
  }

  const infra: Infra = {
    target,
    get fault() {
      return state.fault
    },
    whileInterruptible: () => () => undefined,
    edge: {
      verify: async () => undefined,
      checkWrites: async () => {
        if (state.failWrites) throw new Error("token lacks Zone DNS edit")
      },
      sslMode: async () => state.sslMode,
      customDomainId: async () => {
        call()
        return state.customDomain ? "domain-1" : undefined
      },
      attachCustomDomain: async () => {
        call()
        if (state.failAttaches > 0) {
          state.failAttaches -= 1
          throw new Error("10000: attach failed")
        }
        write("attach custom domain")
        state.customDomain = true
        state.records = []
        lingering = 0
        settleDns()
      },
      detachCustomDomain: async () => {
        call()
        write("detach custom domain")
        state.customDomain = false
        lingering = state.lingeringDomainRecord
        settleDns()
      },
      hostRecords: async () => {
        call()
        return [
          ...((state.customDomain || lingering > 0) && state.customDomainRecord
            ? [{ id: "worker-record", type: "AAAA", content: "100::", proxied: true }]
            : []),
          ...state.records
        ]
      },
      createOriginRecord: async () => {
        call()
        if (state.customDomain || lingering > 0) {
          lingering = Math.max(0, lingering - 1)
          throw new Error("81053: An A, AAAA, or CNAME record with that host already exists")
        }
        if (state.originRecordFailures > 0) {
          state.originRecordFailures -= 1
          throw new Error("1004: DNS Validation Error")
        }
        write("create CNAME to Fly")
        state.records.push({
          id: `record-${++ids}`,
          type: "CNAME",
          content: target.flyOrigin,
          proxied: true
        })
        settleDns()
      },
      deleteRecord: async (id) => {
        call()
        if (id === "worker-record") {
          write("delete the custom domain's record")
          lingering = 0
          return
        }
        write("delete CNAME")
        state.records = state.records.filter((record) => record.id !== id)
        settleDns()
      },
      routes: async () => {
        call()
        return [...state.routes]
      },
      createRoute: async (pattern) => {
        write(`create route ${pattern}`)
        state.routes.push({ id: `route-${++ids}`, pattern, script: target.script })
      },
      deleteRoute: async (id) => {
        write("delete route")
        state.routes = state.routes.filter((route) => route.id !== id)
      },
      hasEdgeSecretRule: async () => state.edgeRuleSecret !== undefined,
      setEdgeSecretRule: async (secret) => {
        write("set edge rule")
        state.edgeRuleSecret = secret
      },
      enableVisitorLocation: async () => write("enable visitor location headers"),
      ensureDnsOnlyCname: async (name, content) => {
        write(`acme record ${name}`)
        state.acmeRecords.set(name, content)
        state.hostCertificate = true
      }
    },
    versions: {
      active: async () => [state.deployed],
      latestTagged: async (tag) =>
        [...state.versions].findLast(([, version]) => version.tag === tag)?.[0],
      message: async (id) => state.versions.get(id)?.message ?? "",
      upload: async (vars, message) => {
        const id = `realtime-${++ids}`
        events.push(`upload ${id} forwarding to ${vars.FORWARD_UNMATCHED_TO}`)
        state.versions.set(id, { kind: "realtime", tag: target.versionTag, message })
        return id
      },
      deploy: async (id) => {
        write(`deploy ${id}`)
        state.deployed = id
        pendingProbes = state.propagationProbes
      }
    },
    fly: {
      secretNames: async () => [...state.flySecrets],
      stageSecret: async (name, value) => {
        events.push(`stage ${name}`)
        state.flySecrets.add(name)
        state.flyEdgeSecret = value
      },
      applySecrets: async () => void events.push("apply Fly secrets"),
      certificateChallenge: async () => ({
        name: `_acme-challenge.${target.host}`,
        target: `${target.host}.abc.flydns.net`
      }),
      servesHostCertificate: async () => state.hostCertificate
    },
    probe: { host: async (path) => host(path), flyOrigin: async (path) => fly(path, false) },
    log: () => undefined,
    sleep: async (ms) => void (clock += ms),
    now: () => clock
  }
  return { target, infra, state, events }
}
