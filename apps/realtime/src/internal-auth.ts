import { createMiddleware } from "hono/factory"

import type { RealtimeBindings } from "./env.js"
import { verifierFor } from "./tickets.js"

export const requireCloud = createMiddleware<{ Bindings: RealtimeBindings }>(async (c, next) => {
  const token = /^Bearer (\S+)$/.exec(c.req.header("authorization") ?? "")?.[1]
  if (token === undefined || !(await verifierFor(c.env).verifyInternalToken(token))) {
    return c.json({ error: "unauthorized" }, 401)
  }
  return next()
})
