import { verifyMcpAccessToken, type McpAccessToken } from "@codevisor/cloud-realtime"
import { createLocalJWKSet } from "jose"

import { createAuth } from "./auth.js"
import { findGrant, type ConnectedAgentGrant } from "./connected-agent-grants.js"
import type { CloudEnv } from "./env.js"

export interface ConnectedAgentAccess {
  readonly access: McpAccessToken
  readonly grant: ConnectedAgentGrant
}

export const connectedAgentAccess = async (
  env: CloudEnv,
  authorization: string | null | undefined
): Promise<ConnectedAgentAccess | undefined> => {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1]
  if (token === undefined) return undefined
  const jwks = await createAuth(env).api.getJwks()
  const access = await verifyMcpAccessToken(token, createLocalJWKSet(jwks), env.PUBLIC_BASE_URL)
  if (access === undefined) return undefined
  const grant = await findGrant(env.DB, access.userId, access.clientId)
  return grant === undefined ? undefined : { access, grant }
}
