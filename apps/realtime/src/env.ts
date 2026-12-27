import type { RealtimeDirectory } from "./directory.js"
import type { UserHub } from "./user-hub.js"

export interface CloudFetcher {
  readonly fetch: (request: Request) => Promise<Response>
}

export interface RealtimeBindings {
  readonly SANDBOX_ARCHIVES?: R2Bucket
  readonly USER_HUB: DurableObjectNamespace<UserHub>
  readonly REALTIME_DIRECTORY: DurableObjectNamespace<RealtimeDirectory>
  readonly CLOUD?: CloudFetcher
  readonly CF_VERSION_METADATA?: WorkerVersionMetadata
  readonly CLOUD_URL?: string
  readonly FORWARD_UNMATCHED_TO?: string
  readonly FORWARD_SECRET?: string
  readonly FORWARD_MCP_TO?: string
  readonly REALTIME_PUBLIC_KEYS?: string
  readonly DEV_AUTH?: string
  readonly HOOKS_BASE_URL?: string
  readonly RELAY_MAP?: string
  readonly RELAY_AUTHORIZE_TOKEN?: string
  readonly RESUME_GRACE_MS?: string
  readonly OAUTH_RESULT_WAIT_MS?: string
  readonly GITHUB_PLUGIN_WEBHOOK_SECRET?: string
  readonly LINEAR_WEBHOOK_SECRET?: string
  readonly SENTRY_WEBHOOK_SECRET?: string
}

export const isDevAuthEnabled = (env: Pick<RealtimeBindings, "DEV_AUTH">): boolean =>
  env.DEV_AUTH === "1"
