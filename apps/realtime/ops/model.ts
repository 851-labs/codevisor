export interface Target {
  readonly host: string
  readonly zone: string
  readonly script: string
  readonly flyApp: string
  readonly flyOrigin: string
  readonly versionTag: string
}

export const PRODUCTION: Target = {
  host: "cloud.codevisor.dev",
  zone: "codevisor.dev",
  script: "codevisor-cloud",
  flyApp: "codevisor-cloud",
  flyOrigin: "codevisor-cloud.fly.dev",
  versionTag: "cutover"
}

export const FAULTS = ["after-detach", "after-origin-record"] as const

export type Fault = (typeof FAULTS)[number]

export const REQUIRED_FLY_SECRETS = [
  "CLOUD_DATABASE_URL",
  "BETTER_AUTH_SECRET",
  "REALTIME_SIGNING_KEY",
  "EDGE_SECRET"
] as const

export type Topology = "combined" | "split" | "mixed"

export interface Route {
  readonly id: string
  readonly pattern: string
  readonly script: string | undefined
}

export interface DnsRecord {
  readonly id: string
  readonly type: string
  readonly content: string
  readonly proxied: boolean
}

export interface Edge {
  readonly verify: () => Promise<void>
  readonly checkWrites: () => Promise<void>
  readonly sslMode: () => Promise<string>
  readonly customDomainId: () => Promise<string | undefined>
  readonly attachCustomDomain: () => Promise<void>
  readonly detachCustomDomain: (id: string) => Promise<void>
  readonly hostRecords: () => Promise<DnsRecord[]>
  readonly createOriginRecord: () => Promise<void>
  readonly deleteRecord: (id: string) => Promise<void>
  readonly routes: () => Promise<Route[]>
  readonly createRoute: (pattern: string) => Promise<void>
  readonly deleteRoute: (id: string) => Promise<void>
  readonly hasEdgeSecretRule: () => Promise<boolean>
  readonly setEdgeSecretRule: (secret: string) => Promise<void>
  readonly enableVisitorLocation: () => Promise<void>
  readonly ensureDnsOnlyCname: (name: string, content: string) => Promise<void>
}

export interface Versions {
  readonly active: () => Promise<string[]>
  readonly latestTagged: (tag: string) => Promise<string | undefined>
  readonly message: (id: string) => Promise<string>
  readonly upload: (vars: Readonly<Record<string, string>>, message: string) => Promise<string>
  readonly deploy: (id: string, message: string) => Promise<void>
}

export interface Fly {
  readonly secretNames: () => Promise<string[]>
  readonly stageSecret: (name: string, value: string) => Promise<void>
  readonly applySecrets: () => Promise<void>
  readonly certificateChallenge: () => Promise<{ readonly name: string; readonly target: string }>
  readonly servesHostCertificate: () => Promise<boolean>
}

export interface ProbeResult {
  readonly status: number
  readonly body: unknown
}

export interface Probe {
  readonly host: (path: string) => Promise<ProbeResult>
  readonly flyOrigin: (path: string) => Promise<ProbeResult>
}

export interface Infra {
  readonly target: Target
  readonly fault: Fault | undefined
  readonly whileInterruptible: (restore: () => Promise<void>) => () => void
  readonly edge: Edge
  readonly versions: Versions
  readonly fly: Fly
  readonly probe: Probe
  readonly log: (line: string) => void
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}
