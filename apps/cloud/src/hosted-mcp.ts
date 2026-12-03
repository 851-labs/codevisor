import { HOSTED_MCP_SCOPE, hostedMcpResource as resourceAt } from "@codevisor/cloud-realtime"

import type { CloudBindings } from "./env.js"

export const HOSTED_MCP_SCOPES = [HOSTED_MCP_SCOPE, "offline_access"] as const

export const ACCESS_TOKEN_LIFETIME_SECONDS = 60 * 60
export const REFRESH_TOKEN_IDLE_LIFETIME_SECONDS = 30 * 24 * 60 * 60

export interface HostedMcpAccount {
  readonly id: string
  readonly email: string
}

export const hostedMcpResource = (env: Pick<CloudBindings, "PUBLIC_BASE_URL">): string =>
  resourceAt(env.PUBLIC_BASE_URL)
