import { connectedAgentDeviceId } from "@codevisor/api"
import {
  CONNECT_TICKET_LIFETIME_MS,
  CONNECTED_AGENT_TICKET_PATH,
  CONNECTED_AGENTS_PATH,
  type ConnectedAgent,
  type ConnectedAgentsBody,
  type ConnectedAgentTicketBody,
  type McpAccessToken
} from "@codevisor/cloud-realtime"
import { type Context, Hono } from "hono"

import { createAuth } from "./auth.js"
import { connectedAgentAccess } from "./connected-agent-access.js"
import { listGrants, revokeGrant, type ConnectedAgentGrant } from "./connected-agent-grants.js"
import type { CloudEnv } from "./env.js"
import { hostedMcpResource } from "./hosted-mcp.js"
import { accountRealtime } from "./realtime.js"

type Ctx = Context<{ Bindings: CloudEnv }>

export const connectedAgentRoutes = new Hono<{ Bindings: CloudEnv }>()

connectedAgentRoutes.post(CONNECTED_AGENT_TICKET_PATH, async (c) => {
  c.header("Cache-Control", "no-store")
  const presented = await connectedAgentAccess(c.env, c.req.header("authorization"))
  if (presented === undefined) return c.json({ error: "invalid_token" }, 401)

  return c.json(await grantTicket(c, presented.access, presented.grant))
})

connectedAgentRoutes.get(CONNECTED_AGENTS_PATH, async (c) => {
  c.header("Cache-Control", "no-store")
  const userId = await sessionUserId(c)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)

  const grants = await listGrants(c.env.DB, userId)
  return c.json({
    apps: grants.map(connectedAgent),
    mcpUrl: hostedMcpResource(c.env)
  } satisfies ConnectedAgentsBody)
})

connectedAgentRoutes.delete(`${CONNECTED_AGENTS_PATH}/:clientId`, async (c) => {
  const userId = await sessionUserId(c)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)

  const grantId = await revokeGrant(c.env.DB, userId, c.req.param("clientId"))
  if (grantId === undefined) return c.json({ error: "not found" }, 404)

  await accountRealtime(c.env, userId).revokeSessions([grantId])
  return c.body(null, 204)
})

const grantTicket = async (
  c: Ctx,
  access: McpAccessToken,
  grant: ConnectedAgentGrant
): Promise<ConnectedAgentTicketBody> => {
  const now = Date.now()
  const deviceId = connectedAgentDeviceId(grant.id)
  const expiresAtMs = Math.min(now + CONNECT_TICKET_LIFETIME_MS, access.expiresAtMs)
  const ticket = await c.env.realtimeSigner.signConnectTicket({
    userId: access.userId,
    kind: "connected-agent",
    deviceId,
    sessionId: grant.id,
    issuedAtMs: now,
    expiresAtMs
  })
  return {
    ticket,
    expiresAt: new Date(expiresAtMs).toISOString(),
    grant: { id: grant.id, deviceId, clientName: grant.clientName }
  }
}

const sessionUserId = async (c: Ctx): Promise<string | undefined> => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers })
  return session?.user.id
}

const connectedAgent = (grant: ConnectedAgentGrant): ConnectedAgent => ({
  clientId: grant.clientId,
  name: grant.clientName,
  ...(grant.uri === null ? {} : { uri: grant.uri }),
  ...(grant.connectedAt === null ? {} : { connectedAt: grant.connectedAt.toISOString() })
})
