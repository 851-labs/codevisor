import type { CloudDatabase } from "@codevisor/cloud-db"
import type { RealtimeClient, RealtimeSigner } from "@codevisor/cloud-realtime"
import type { BetterAuthRateLimitOptions } from "better-auth"

import type { SandboxRuntime } from "./sandboxes/services.js"

export type RateLimitStorage = NonNullable<BetterAuthRateLimitOptions["customStorage"]>

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface CloudBindings {
  PUBLIC_BASE_URL: string
  INSTANCE_NAME: string
  BETTER_AUTH_SECRET?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  GITHUB_PLUGIN_CLIENT_ID?: string
  GITHUB_PLUGIN_CLIENT_SECRET?: string
  GITHUB_PLUGIN_PRIVATE_KEY?: string
  MCP_GITHUB_CLIENT_ID?: string
  MCP_GITHUB_CLIENT_SECRET?: string
  MCP_SLACK_CLIENT_ID?: string
  MCP_SLACK_CLIENT_SECRET?: string
  MANAGED_OAUTH_CLOUD_CALLBACK?: string
  OAUTH_CLIENT_FETCH?: FetchLike
  APPLE_CLIENT_ID?: string
  APPLE_NATIVE_CLIENT_ID?: string
  APPLE_TEAM_ID?: string
  APPLE_KEY_ID?: string
  APPLE_PRIVATE_KEY?: string
  RESEND_API_KEY?: string
  AUTH_EMAIL_FROM?: string
  AUTH_EMAIL_FETCH?: FetchLike
  PLUGIN_REPORT_SLACK_WEBHOOK?: string
  PLUGIN_REPORT_FETCH?: FetchLike
  IOS_DISTRIBUTION_ENABLED?: string
  DEV_AUTH?: string
  RELAY_MAP?: string
  REALTIME_SIGNING_KEY?: string
  REALTIME_URL?: string
  ADVERTISED_API_URL?: string
  ADVERTISED_REALTIME_URL?: string
  CLOUD_RUNTIME?: string
  SANDBOX_SECRETS_KEY?: string
  SANDBOX_INSTALL_URL?: string
  SANDBOX_SERVER_ARCHIVE_BASE?: string
  SANDBOX_DEV_INSTANCE?: string
  SANDBOX_CLOUD_URL?: string
}

export interface CloudEnv extends CloudBindings {
  readonly DB: CloudDatabase
  readonly realtime: RealtimeClient
  readonly realtimeSigner: RealtimeSigner
  readonly rateLimitStorage: RateLimitStorage | undefined
  readonly sandboxRuntime?: SandboxRuntime
}

export const sandboxCloudUrl = (
  env: Pick<CloudBindings, "SANDBOX_CLOUD_URL" | "ADVERTISED_API_URL" | "PUBLIC_BASE_URL">
): string =>
  (env.SANDBOX_CLOUD_URL ?? env.ADVERTISED_API_URL ?? env.PUBLIC_BASE_URL).replace(/\/+$/, "")

export const isDevAuthEnabled = (env: Pick<CloudBindings, "DEV_AUTH">): boolean =>
  env.DEV_AUTH === "1"

export const DEV_USER = {
  email: "dev@codevisor.local",
  password: "codevisor-dev-password",
  name: "Dev User"
} as const
