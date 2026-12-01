import type { CloudBindings } from "../env.js"
import type { TrustedProxy } from "./edge-headers.js"

export interface NodeServerConfig {
  readonly bindings: CloudBindings
  readonly databaseUrl: string
  readonly poolMax: number
  readonly port: number
  readonly hostname: string
  readonly trustedProxy: TrustedProxy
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
  trustedProxy: environment.TRUSTED_PROXY === "cloudflare" ? "cloudflare" : "none",
  onFly: environment.FLY_APP_NAME !== undefined,
  scheduledWork: environment.SCHEDULED_WORK !== "off"
})

const defaultPoolMax = 4
const defaultPort = 8080

const bindingNames = [
  "BETTER_AUTH_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "MCP_GITHUB_CLIENT_ID",
  "MCP_GITHUB_CLIENT_SECRET",
  "MCP_SLACK_CLIENT_ID",
  "MCP_SLACK_CLIENT_SECRET",
  "MANAGED_OAUTH_CLOUD_CALLBACK",
  "APPLE_CLIENT_ID",
  "APPLE_NATIVE_CLIENT_ID",
  "APPLE_TEAM_ID",
  "APPLE_KEY_ID",
  "APPLE_PRIVATE_KEY",
  "RESEND_API_KEY",
  "AUTH_EMAIL_FROM",
  "PLUGIN_REPORT_SLACK_WEBHOOK",
  "DEV_AUTH",
  "RELAY_MAP",
  "REALTIME_SIGNING_KEY",
  "REALTIME_URL"
] as const

const cloudBindings = (environment: Environment): CloudBindings => {
  const bindings: CloudBindings = {
    PUBLIC_BASE_URL: required(environment, "PUBLIC_BASE_URL"),
    INSTANCE_NAME: environment.INSTANCE_NAME ?? "Codevisor Cloud"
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
