import { Hono } from "hono"

import { directory, tunnelPlacement } from "./directory.js"
import type { RealtimeBindings } from "./env.js"
import { isEndpointId } from "./hub-tunnel.js"

export const relayAuthorize = new Hono<{ Bindings: RealtimeBindings }>()

relayAuthorize.post("/api/relay/authorize", async (c) => {
  const tokens = bearerTokens(c.env)
  if (tokens.length === 0) return c.notFound()

  const presented = c.req.header("authorization")?.replace(/^Bearer /, "")
  if (presented === undefined || !tokens.includes(presented)) return c.text("false", 401)

  const endpointId = (
    c.req.header("x-iroh-nodeid") ?? c.req.header("x-iroh-endpoint-id")
  )?.toLowerCase()
  if (!isEndpointId(endpointId)) return c.text("false", 403)

  const placement = await tunnelPlacement(directory(c.env), endpointId)
  return placement === undefined ? c.text("false", 403) : c.text("true")
})

const bearerTokens = (env: RealtimeBindings): string[] =>
  (env.RELAY_AUTHORIZE_TOKEN ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
