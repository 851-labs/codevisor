import {
  PRODUCTION,
  type DnsRecord,
  type Infra,
  type ProbeResult,
  type Target
} from "../../ops/model.js"

export interface Version {
  readonly kind: "combined" | "realtime"
  readonly config: Readonly<Record<string, unknown>>
  readonly secrets: Readonly<Record<string, string>>
}

export interface SimulatedCloud {
  readonly target: Target
  readonly state: {
    versions: Map<string, Version>
    deployed: string
    served: string
    propagationProbes: number
    domainService: string | undefined
    records: DnsRecord[]
    otherDomains: Map<string, string>
    otherRecords: Map<string, DnsRecord[]>
    unpublished: Map<string, number>
    flyForwardSecret: string | undefined
    flyHealthy: boolean
    flyFailsOnDeploy: boolean
    deleted: boolean
  }
  readonly events: string[]
  readonly infra: Infra
  readonly host: (path: string) => ProbeResult
  readonly fly: (path: string, headers: Readonly<Record<string, string>>) => ProbeResult
  readonly deploy: (version: Version) => string
  readonly activate: (id: string) => void
}

export const FORWARD_SECRET = "forward-secret-for-tests"
export const RUNNER_ADDRESS = "203.0.113.9"

export const simulatedCloud = (target: Target = PRODUCTION): SimulatedCloud => {
  const events: string[] = []
  const state: SimulatedCloud["state"] = {
    versions: new Map([["combined-1", { kind: "combined", config: {}, secrets: {} }]]),
    deployed: "combined-1",
    served: "combined-1",
    propagationProbes: 2,
    domainService: target.script,
    records: [{ id: "managed", type: "AAAA", content: "100::", proxied: true }],
    otherDomains: new Map(),
    otherRecords: new Map(),
    unpublished: new Map(),
    flyForwardSecret: FORWARD_SECRET,
    flyHealthy: true,
    flyFailsOnDeploy: false,
    deleted: false
  }
  let pending = 0
  let clock = 0

  const servedVersion = (): [string, Version] => {
    if (state.served !== state.deployed && --pending <= 0) state.served = state.deployed
    return [state.served, state.versions.get(state.served)!]
  }
  const fly = (path: string, headers: Readonly<Record<string, string>>): ProbeResult => {
    if (!state.flyHealthy) return { status: 502, body: "fly unavailable" }
    if (path === "/health") {
      return { status: 200, body: { ok: true, service: "cloud", runtime: "node" } }
    }
    if (path === "/health/edge") {
      const trusted =
        state.flyForwardSecret !== undefined &&
        headers["x-codevisor-forward"] === state.flyForwardSecret &&
        headers["x-codevisor-client-ip"] !== undefined
      return {
        status: 200,
        body: trusted
          ? { edge: true, via: "worker", client: headers["x-codevisor-client-ip"] }
          : { edge: false, via: "none", client: RUNNER_ADDRESS }
      }
    }
    if (path === "/.well-known/codevisor")
      return { status: 200, body: { service: "codevisor-cloud" } }
    if (path === "/api/auth/get-session") return { status: 200, body: null }
    return { status: 404, body: "404 Not Found" }
  }
  const host = (path: string): ProbeResult => {
    if (state.domainService !== target.script || state.deleted) {
      throw new Error(`getaddrinfo ENOTFOUND ${target.host}`)
    }
    const [id, version] = servedVersion()
    if (version.kind === "combined") {
      return path === "/health"
        ? { status: 200, body: { ok: true } }
        : { status: 404, body: "404 Not Found" }
    }
    if (path === "/health" || path === "/internal/health") {
      return { status: 200, body: { ok: true, service: "realtime", version: id } }
    }
    if (path === "/connect") return { status: 426, body: { error: "websocket upgrade required" } }
    const secret = version.secrets.FORWARD_SECRET
    const forwarded = fly(
      path,
      secret === undefined
        ? {}
        : { "x-codevisor-forward": secret, "x-codevisor-client-ip": RUNNER_ADDRESS }
    )
    return { ...forwarded, timing: 12 }
  }
  const attachDomains = (config: Readonly<Record<string, unknown>>) => {
    const routes: unknown = config.routes
    for (const route of Array.isArray(routes) ? routes : []) {
      const name: unknown = Reflect.get(Object(route), "pattern")
      if (typeof name !== "string" || name === target.host || state.otherDomains.has(name)) continue
      state.otherDomains.set(name, target.script)
      state.otherRecords.set(name, [
        { id: `managed-${name}`, type: "AAAA", content: "100::", proxied: true }
      ])
      state.unpublished.set(name, 2)
      events.push(`attach ${name}`)
    }
  }
  const deploy = (version: Version): string => {
    attachDomains(version.config)
    const id = crypto.randomUUID()
    state.versions.set(id, version)
    events.push(`deploy ${id}`)
    activate(id)
    if (state.flyFailsOnDeploy) state.flyHealthy = false
    return id
  }
  const activate = (id: string): void => {
    if (!state.versions.has(id)) throw new Error(`no version ${id}`)
    events.push(`activate ${id}`)
    state.deployed = id
    pending = state.propagationProbes
  }

  const infra: Infra = {
    target,
    published: async (name) => {
      if (!state.otherDomains.has(name) && name !== target.host) return false
      const remaining = state.unpublished.get(name) ?? 0
      state.unpublished.set(name, remaining - 1)
      return remaining <= 0
    },
    fault: undefined,
    edge: {
      customDomainService: async (name = target.host) =>
        name === target.host ? state.domainService : state.otherDomains.get(name),
      attachedDomains: async () => [
        ...(state.domainService === target.script
          ? [{ id: "primary", hostname: target.host }]
          : []),
        ...[...state.otherDomains]
          .filter(([, service]) => service === target.script)
          .map(([hostname]) => ({ id: `domain-${hostname}`, hostname }))
      ],
      detachDomain: async (id) => {
        const hostname = id.replace(/^domain-/, "")
        state.otherDomains.delete(hostname)
        state.otherRecords.delete(hostname)
        events.push(`detach ${hostname}`)
      },
      hostRecords: async (name = target.host) =>
        name === target.host ? [...state.records] : [...(state.otherRecords.get(name) ?? [])]
    },
    workers: {
      active: async () => [state.deployed],
      deploy: async (input) =>
        deploy({ kind: "realtime", config: input.config, secrets: input.secrets }),
      activate: async (id) => activate(id)
    },
    probe: {
      host: async (path) => host(path),
      flyOrigin: async (path, headers) => fly(path, headers ?? {})
    },
    log: () => undefined,
    sleep: async (ms) => void (clock += ms),
    now: () => clock
  }
  return { target, state, events, infra, host, fly, deploy, activate }
}
