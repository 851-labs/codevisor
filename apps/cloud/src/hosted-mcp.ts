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

export const hostedMcpOpenTo = (
  env: Pick<CloudBindings, "HOSTED_MCP_ACCOUNTS">,
  account: HostedMcpAccount
): boolean => {
  const allowed = allowedAccounts(env.HOSTED_MCP_ACCOUNTS)
  if (allowed.includes(everyone)) return true

  const email = account.email.toLowerCase()
  return allowed.some((entry) => entry === account.id || entry.toLowerCase() === email)
}

const everyone = "*"

const allowedAccounts = (value: string | undefined): ReadonlyArray<string> =>
  (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
