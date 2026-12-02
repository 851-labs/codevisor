import {
  CUTOVER,
  type DnsRecord,
  type Infra,
  type ProbeResult,
  type Route
} from "../../ops/model.js"

export const ROUTE_PATTERNS = [
  "cloud.codevisor.dev/connect*",
  "cloud.codevisor.dev/i/*",
  "cloud.codevisor.dev/internal/*"
]

interface Version {
  readonly kind: "combined" | "realtime"
  readonly tag?: string
  readonly message: string
}

export interface Simulation {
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
    failNextOriginRecord: boolean
    failWrites: boolean
    acmeRecords: Map<string, string>
    edgeRuleWorks: boolean
    customDomainRecord: boolean
  }
  readonly events: string[]
}

const fly = (path: string, edge = false): ProbeResult => {
  if (path === "/health")
    return { status: 200, body: { ok: true, service: "cloud", runtime: "node" } }
  if (path === "/health/edge") return { status: 200, body: { edge } }
  return { status: 404, body: "404 Not Found" }
}

export const simulation = (): Simulation => {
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
    failNextOriginRecord: false,
    failWrites: false,
    acmeRecords: new Map(),
    edgeRuleWorks: true,
    customDomainRecord: true
  }
  let pendingProbes = 0
  let clock = 0
  let ids = 0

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
    return fly(path, edgeArrives())
  }
  const edgeArrives = (): boolean => state.edgeRuleWorks && state.edgeRuleSecret !== undefined
  const routed = (path: string): boolean =>
    state.routes.some((route) =>
      path.startsWith(route.pattern.replace(CUTOVER.host, "").replace(/\*$/, ""))
    )
  const host = (path: string): ProbeResult => {
    if (state.customDomain) return worker(path)
    if (state.records.some((record) => record.content === CUTOVER.flyOrigin)) {
      return routed(path) ? worker(path) : fly(path, edgeArrives())
    }
    return { status: 530, body: "error 1016" }
  }
  const write = (event: string) => {
    if (state.failWrites) throw new Error("token lacks Zone DNS edit")
    events.push(event)
  }

  const infra: Infra = {
    edge: {
      verify: async () => undefined,
      checkWrites: async () => {
        if (state.failWrites) throw new Error("token lacks Zone DNS edit")
      },
      sslMode: async () => state.sslMode,
      customDomainId: async () => (state.customDomain ? "domain-1" : undefined),
      attachCustomDomain: async () => {
        if (state.records.length > 0)
          throw new Error("hostname already has externally managed DNS records")
        write("attach custom domain")
        state.customDomain = true
      },
      detachCustomDomain: async () => {
        write("detach custom domain")
        state.customDomain = false
      },
      hostRecords: async () => [
        ...(state.customDomain && state.customDomainRecord
          ? [{ id: "worker-record", type: "AAAA", content: "100::", proxied: true }]
          : []),
        ...state.records
      ],
      createOriginRecord: async () => {
        if (state.customDomain) throw new Error("a record for this hostname already exists")
        if (state.failNextOriginRecord) {
          state.failNextOriginRecord = false
          throw new Error("record already exists")
        }
        write("create CNAME to Fly")
        state.records.push({
          id: `record-${++ids}`,
          type: "CNAME",
          content: CUTOVER.flyOrigin,
          proxied: true
        })
      },
      deleteRecord: async (id) => {
        write("delete CNAME")
        state.records = state.records.filter((record) => record.id !== id)
      },
      routes: async () => [...state.routes],
      createRoute: async (pattern) => {
        write(`create route ${pattern}`)
        state.routes.push({ id: `route-${++ids}`, pattern, script: CUTOVER.script })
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
      ensureDnsOnlyCname: async (name, target) => {
        write(`acme record ${name}`)
        state.acmeRecords.set(name, target)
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
        state.versions.set(id, { kind: "realtime", tag: CUTOVER.versionTag, message })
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
        name: "_acme-challenge.cloud.codevisor.dev",
        target: "cloud.codevisor.dev.abc.flydns.net"
      }),
      servesHostCertificate: async () => state.hostCertificate
    },
    probe: { host: async (path) => host(path), flyOrigin: async (path) => fly(path, false) },
    log: () => undefined,
    sleep: async (ms) => void (clock += ms),
    now: () => clock
  }
  return { infra, state, events }
}
