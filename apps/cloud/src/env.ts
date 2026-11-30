import type { CloudDatabase } from "./db/database.js"

export interface CloudBindings extends Omit<Env, "APPLE_NATIVE_CLIENT_ID" | "RELAY_MAP"> {
  BETTER_AUTH_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  MCP_GITHUB_CLIENT_ID?: string
  MCP_GITHUB_CLIENT_SECRET?: string
  MCP_SLACK_CLIENT_ID?: string
  MCP_SLACK_CLIENT_SECRET?: string
  MANAGED_OAUTH_CLOUD_CALLBACK?: string
  OAUTH_CLIENT_FETCH?: (input: string, init?: RequestInit) => Promise<Response>
  APPLE_CLIENT_ID?: string
  APPLE_NATIVE_CLIENT_ID?: string
  APPLE_TEAM_ID?: string
  APPLE_KEY_ID?: string
  APPLE_PRIVATE_KEY?: string
  RESEND_API_KEY?: string
  AUTH_EMAIL_FROM?: string
  AUTH_EMAIL_FETCH?: (input: string, init?: RequestInit) => Promise<Response>
  PLUGIN_REPORT_SLACK_WEBHOOK?: string
  PLUGIN_REPORT_FETCH?: (input: string, init?: RequestInit) => Promise<Response>
  DEV_AUTH?: string
  HOOKS_BASE_URL?: string
  GMAIL_PUSH_AUDIENCE?: string
  GMAIL_PUSH_SERVICE_ACCOUNT?: string
  GMAIL_PUSH_TOPIC?: string
  LINEAR_WEBHOOK_SECRET?: string
  SENTRY_WEBHOOK_SECRET?: string
  RESUME_GRACE_MS?: string
  OAUTH_RESULT_WAIT_MS?: string
  RELAY_MAP?: string
  RELAY_AUTHORIZE_TOKEN?: string
}

export interface CloudEnv extends CloudBindings {
  readonly DB: CloudDatabase
}

export const isDevAuthEnabled = (env: CloudBindings): boolean => env.DEV_AUTH === "1"

export const DEV_USER = {
  email: "dev@codevisor.local",
  password: "codevisor-dev-password",
  name: "Dev User"
} as const
