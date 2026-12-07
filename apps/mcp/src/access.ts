import {
  CODEVISOR_LINKS,
  CODEVISOR_NAME,
  HOSTED_MCP_PATH,
  HOSTED_MCP_SCOPE,
  hostedMcpResource,
  verifyMcpAccessToken,
  type McpAccessToken
} from "@codevisor/cloud-realtime"
import { createRemoteJWKSet, type JWTVerifyGetKey } from "jose"

export const PROTECTED_RESOURCE_PATH = `/.well-known/oauth-protected-resource${HOSTED_MCP_PATH}`

export interface AccessVerifier {
  readonly verify: (authorization: string | undefined) => Promise<McpAccessToken | undefined>
}

export const makeAccessVerifier = (options: {
  readonly publicBaseUrl: string
  readonly keys: JWTVerifyGetKey
}): AccessVerifier => ({
  verify: async (authorization) => {
    const token = bearerToken(authorization)
    if (token === undefined) return undefined
    return verifyMcpAccessToken(token, options.keys, options.publicBaseUrl).catch(() => undefined)
  }
})

export const cloudKeys = (cloudUrl: string): JWTVerifyGetKey =>
  createRemoteJWKSet(new URL(`${cloudUrl}/api/auth/jwks`))

export const bearerToken = (authorization: string | undefined): string | undefined => {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "")
  return match?.[1]
}

export const protectedResourceMetadata = (publicBaseUrl: string) => ({
  resource: hostedMcpResource(publicBaseUrl),
  authorization_servers: [publicBaseUrl],
  scopes_supported: [HOSTED_MCP_SCOPE, "offline_access"],
  bearer_methods_supported: ["header"],
  resource_name: CODEVISOR_NAME,
  resource_documentation: CODEVISOR_LINKS.documentation,
  resource_policy_uri: CODEVISOR_LINKS.privacyPolicy,
  resource_tos_uri: CODEVISOR_LINKS.termsOfService
})

export const unauthorizedChallenge = (publicBaseUrl: string, error?: "invalid_token"): string =>
  [
    `Bearer resource_metadata="${publicBaseUrl}${PROTECTED_RESOURCE_PATH}"`,
    `scope="${HOSTED_MCP_SCOPE} offline_access"`,
    ...(error === undefined ? [] : [`error="${error}"`])
  ].join(", ")
