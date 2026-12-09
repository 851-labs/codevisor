import type { CloudBindings } from "../env.js"
import { CLOUD_SECRET_NAMES } from "../ops/secret-names.js"
import type { EdgeTrust } from "./edge-headers.js"

export interface NodeServerConfig {
  readonly bindings: CloudBindings
  readonly databaseUrl: string
  readonly poolMax: number
  readonly port: number
  readonly hostname: string
  readonly edgeTrust: EdgeTrust
  readonly onFly: boolean
  readonly scheduledWork: boolean
}

type Environment = Readonly<Record<string, string | undefined>>

export const nodeServerConfig = (environment: Environment): NodeServerConfig => ({
  bindings: cloudBindings(environment),
  databaseUrl: required(environment, "CLOUD_DATABASE_URL"),
  poolMax: positiveInteger(environment.DATABASE_POOL_MAX, defaultPoolMax),
  port: positiveInteger(environment.PORT, defaultPort),
  hostname: environment.HOST ?? "0.0.0.0",
  edgeTrust: {
    proxy: environment.TRUSTED_PROXY === "cloudflare" ? "cloudflare" : "none",
    edgeSecret: environment.EDGE_SECRET || undefined,
    forwardSecret: environment.FORWARD_SECRET || undefined
  },
  onFly: environment.FLY_APP_NAME !== undefined,
  scheduledWork: environment.SCHEDULED_WORK !== "off"
})

const defaultPoolMax = 4
const defaultPort = 8080

const bindingNames = [
  ...CLOUD_SECRET_NAMES,
  "APPLE_NATIVE_CLIENT_ID",
  "DEV_AUTH",
  "RELAY_MAP",
  "REALTIME_URL",
  "ADVERTISED_API_URL",
  "ADVERTISED_REALTIME_URL",
  "SANDBOX_INSTALL_URL",
  "SANDBOX_SERVER_ARCHIVE_BASE",
  "SANDBOX_DEV_INSTANCE",
  "SANDBOX_CLOUD_URL"
] as const

const cloudBindings = (environment: Environment): CloudBindings => {
  const bindings: CloudBindings = {
    PUBLIC_BASE_URL: required(environment, "PUBLIC_BASE_URL"),
    INSTANCE_NAME: environment.INSTANCE_NAME ?? "Codevisor Cloud",
    CLOUD_RUNTIME: "node"
  }
  for (const name of bindingNames) {
    const value = environment[name]
    if (value !== undefined && value !== "") bindings[name] = value
  }
  return bindings
}

const required = (environment: Environment, name: string): string => {
  const value = environment[name]
  if (value === undefined || value === "") throw new Error(`${name} is required`)
  return value
}

const positiveInteger = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}
