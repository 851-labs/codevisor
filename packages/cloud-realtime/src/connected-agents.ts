import { jwtVerify, type JWTVerifyGetKey } from "jose"
import { z } from "zod"

export const CONNECTED_AGENTS_PATH = "/api/connected-agents"
export const CONNECTED_AGENT_TICKET_PATH = "/api/connected-agents/ticket"
export const HOSTED_MCP_PATH = "/mcp"
export const HOSTED_MCP_SCOPE = "codevisor"

export const hostedMcpResource = (publicBaseUrl: string): string =>
  `${publicBaseUrl}${HOSTED_MCP_PATH}`

export interface McpAccessToken {
  readonly userId: string
  readonly clientId: string
  readonly expiresAtMs: number
}

export const verifyMcpAccessToken = async (
  token: string,
  keys: JWTVerifyGetKey,
  publicBaseUrl: string
): Promise<McpAccessToken | undefined> => {
  const verified = await jwtVerify(token, keys, {
    issuer: publicBaseUrl,
    audience: hostedMcpResource(publicBaseUrl),
    algorithms: ["EdDSA"]
  }).catch(() => undefined)
  const claims = AccessTokenClaims.safeParse(verified?.payload)
  if (!claims.success || !claims.data.scope.split(" ").includes(HOSTED_MCP_SCOPE)) return undefined

  return {
    userId: claims.data.sub,
    clientId: claims.data.azp,
    expiresAtMs: claims.data.exp * 1000
  }
}

export const ConnectedAgentTicketBody = z.object({
  ticket: z.string().min(1),
  expiresAt: z.string(),
  grant: z.object({
    id: z.string().min(1),
    deviceId: z.string().min(1),
    clientName: z.string()
  })
})
export type ConnectedAgentTicketBody = z.infer<typeof ConnectedAgentTicketBody>

export const ConnectedAgent = z.object({
  clientId: z.string(),
  name: z.string(),
  uri: z.string().optional(),
  connectedAt: z.string().optional()
})
export type ConnectedAgent = z.infer<typeof ConnectedAgent>

export const ConnectedAgentsBody = z.object({
  apps: z.array(ConnectedAgent),
  mcpUrl: z.string().optional()
})
export type ConnectedAgentsBody = z.infer<typeof ConnectedAgentsBody>

const AccessTokenClaims = z.object({
  sub: z.string().min(1),
  azp: z.string().min(1),
  scope: z.string(),
  exp: z.number().int()
})
