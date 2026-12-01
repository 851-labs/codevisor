import type { ConnectTicket } from "@codevisor/cloud-realtime"
import { TUNNEL_ENDPOINT_HEADER } from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import type { RealtimeBindings } from "./env.js"
import {
  HUB_DEVICE_ID_HEADER,
  HUB_ISSUED_AT_HEADER,
  HUB_KIND_HEADER,
  HUB_SESSION_HEADER
} from "./hub-accept.js"
import { isEndpointId } from "./hub-tunnel.js"
import { userHub } from "./location.js"
import { connectTicket } from "./tickets.js"

export const connectRoutes = new Hono<{ Bindings: RealtimeBindings }>()

connectRoutes.get("/connect", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "websocket upgrade required" }, 426)
  }
  const outcome = await connectTicket(c.env, c.req.raw)
  if ("refused" in outcome) return outcome.refused

  const { ticket } = outcome
  const endpointId = c.req.header(TUNNEL_ENDPOINT_HEADER)
  const deviceId = connectingDeviceId(ticket, endpointId)
  const hub = userHub(c.env, ticket.userId, c.req.raw)
  await registerEndpoint(hub, { userId: ticket.userId, deviceId, kind: ticket.kind, endpointId })
  return hub.fetch(new Request(c.req.raw.url, { headers: hubHeaders(c.req.raw, ticket) }))
})

interface EndpointClaim {
  readonly userId: string
  readonly deviceId: string
  readonly kind: string
  readonly endpointId: string | undefined
}

const connectingDeviceId = (ticket: ConnectTicket, endpointId: string | undefined): string =>
  ticket.kind === "machine" ? ticket.deviceId! : `app:${endpointId ?? ""}`

const registerEndpoint = async (
  hub: ReturnType<typeof userHub>,
  claim: EndpointClaim
): Promise<void> => {
  const endpointId = claim.endpointId?.toLowerCase()
  if (!isEndpointId(endpointId)) return

  try {
    await hub.registerTunnelEndpoint({ ...claim, endpointId })
  } catch (cause) {
    console.error("tunnel endpoint registration failed", cause)
  }
}

const hubHeaders = (request: Request, ticket: ConnectTicket): Headers => {
  const headers = new Headers(request.headers)
  for (const name of forwardedCredentialHeaders) headers.delete(name)
  headers.set(HUB_KIND_HEADER, ticket.kind)
  headers.set(HUB_ISSUED_AT_HEADER, String(ticket.issuedAtMs))
  if (ticket.kind === "machine") headers.set(HUB_DEVICE_ID_HEADER, ticket.deviceId!)
  if (ticket.sessionId !== undefined) headers.set(HUB_SESSION_HEADER, ticket.sessionId)
  return headers
}

const forwardedCredentialHeaders = [
  "authorization",
  "x-api-key",
  HUB_KIND_HEADER,
  HUB_DEVICE_ID_HEADER,
  HUB_SESSION_HEADER,
  HUB_ISSUED_AT_HEADER
]
