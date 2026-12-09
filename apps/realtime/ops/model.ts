export interface Target {
  readonly host: string
  readonly hostnames: Readonly<Record<string, string>>
  readonly apiHost: string
  readonly zone: string
  readonly script: string
  readonly flyApp: string
  readonly flyOrigin: string
  readonly mcpApp: string
  readonly mcpOrigin: string
}

export const PRODUCTION: Target = {
  host: "cloud.codevisor.dev",
  hostnames: {
    "cloud.codevisor.dev": "cloud.codevisor.dev",
    "realtime.codevisor.dev": "realtime.codevisor.dev"
  },
  apiHost: "api.codevisor.dev",
  zone: "codevisor.dev",
  script: "codevisor-cloud",
  flyApp: "codevisor-cloud",
  flyOrigin: "codevisor-cloud.fly.dev",
  mcpApp: "codevisor-mcp",
  mcpOrigin: "codevisor-mcp.fly.dev"
}

export const REHEARSAL: Target = {
  host: "realtime-rehearsal.codevisor.dev",
  hostnames: {
    "cloud.codevisor.dev": "realtime-rehearsal.codevisor.dev",
    "realtime.codevisor.dev": "rt-rehearsal.codevisor.dev"
  },
  apiHost: "api-rehearsal.codevisor.dev",
  zone: "codevisor.dev",
  script: "codevisor-realtime-rehearsal",
  flyApp: "codevisor-realtime-rehearsal",
  flyOrigin: "codevisor-realtime-rehearsal.fly.dev",
  mcpApp: "codevisor-mcp-rehearsal",
  mcpOrigin: "codevisor-mcp-rehearsal.fly.dev"
}

export const FAULTS = ["after-deploy"] as const

export type Fault = (typeof FAULTS)[number]

export type Served = "combined" | "realtime" | "unknown"

export interface DnsRecord {
  readonly id: string
  readonly type: string
  readonly content: string
  readonly proxied: boolean
}

export interface Edge {
  readonly customDomainService: (host?: string) => Promise<string | undefined>
  readonly attachedDomains: () => Promise<
    ReadonlyArray<{ readonly id: string; readonly hostname: string }>
  >
  readonly detachDomain: (id: string) => Promise<void>
  readonly hostRecords: (host?: string) => Promise<DnsRecord[]>
}

export interface DeployInput {
  readonly config: Readonly<Record<string, unknown>>
  readonly secrets: Readonly<Record<string, string>>
}

export interface Workers {
  readonly active: () => Promise<string[]>
  readonly deploy: (input: DeployInput) => Promise<string>
  readonly activate: (version: string, message: string) => Promise<void>
}

export interface ProbeResult {
  readonly status: number
  readonly body: unknown
  readonly timing?: number
}

export interface Probe {
  readonly host: (path: string) => Promise<ProbeResult>
  readonly flyOrigin: (
    path: string,
    headers?: Readonly<Record<string, string>>
  ) => Promise<ProbeResult>
}

export interface Infra {
  readonly target: Target
  readonly published: (host: string) => Promise<boolean>
  readonly fault: Fault | undefined
  readonly edge: Edge
  readonly workers: Workers
  readonly probe: Probe
  readonly log: (line: string) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}
