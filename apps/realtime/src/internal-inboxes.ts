import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { RealtimeBindings } from "./env.js"
import { hooksBaseUrl, INBOXES_OFF, inboxUrl } from "./inbox-config.js"
import { inboxRouteConfig } from "./inbox-route-configs.js"
import { userHub } from "./location.js"

export const MAX_ROUTE_KEYS = 50

export const internalInboxes = new Hono<{ Bindings: RealtimeBindings }>()

internalInboxes.post("/accounts/:userId/inboxes", bodyLimit({ maxSize: 8_192 }), async (c) => {
  const hooksBase = hooksBaseUrl(c.env)
  if (hooksBase === undefined) return c.json({ error: INBOXES_OFF }, 503)

  const target = InboxTargetBody.safeParse(await c.req.json<unknown>().catch(() => undefined))
  if (!target.success) return c.json({ error: "invalid inbox" }, 400)

  const userId = c.req.param("userId")
  const outcome = await hub(c).provisionInbox(userId, target.data)
  if (outcome === "too-many") return c.json({ error: "too many inboxes" }, 409)

  c.header("Cache-Control", "no-store")
  return c.json({ id: outcome.id, url: inboxUrl(hooksBase, outcome.id) })
})

internalInboxes.get("/accounts/:userId/inboxes", async (c) => {
  const target = InboxTargetBody.safeParse(c.req.query())
  if (!target.success) return c.json({ error: "invalid inbox" }, 400)

  const id = await hub(c).findInbox(target.data)
  if (id === undefined) return c.json(unknownInbox, 404)

  c.header("Cache-Control", "no-store")
  return c.json({ id })
})

internalInboxes.put("/accounts/:userId/inboxes/:id/devices/:deviceId", async (c) => {
  const outcome = await hub(c).subscribeInbox(c.req.param("id"), c.req.param("deviceId"))
  if (outcome === "unknown-inbox") return c.json(unknownInbox, 404)
  if (outcome === "unknown-device") return c.json({ error: "machine is not connected" }, 409)

  return c.json({ ok: true })
})

internalInboxes.delete("/accounts/:userId/inboxes/:id/devices/:deviceId", async (c) => {
  const known = await hub(c).unsubscribeInbox(c.req.param("id"), c.req.param("deviceId"))
  return known ? c.json({ ok: true }) : c.json(unknownInbox, 404)
})

internalInboxes.put(
  "/accounts/:userId/inboxes/:id/routes/:route",
  bodyLimit({ maxSize: 8_192 }),
  async (c) => {
    const inboxId = c.req.param("id")
    if (!(await hub(c).hasInbox(inboxId))) return c.json(unknownInbox, 404)

    const route = inboxRouteConfig(c.env, c.req.param("route"))
    if (route === undefined) return c.json({ error: "unknown route" }, 404)
    if (route.config === undefined) return c.json({ error: route.unavailable }, 503)

    const body = RouteBody.safeParse(await c.req.json<unknown>().catch(() => undefined))
    if (!body.success) return c.json({ error: "invalid route key" }, 400)

    const keys = routeKeysOf(body.data)
    const routed = await hub(c).routeInbox(
      c.req.param("userId"),
      inboxId,
      c.req.param("route"),
      keys
    )
    return routed ? c.json({ config: route.config }) : c.json(unknownInbox, 404)
  }
)

internalInboxes.delete("/accounts/:userId/inboxes/:id", async (c) => {
  const deleted = await hub(c).deleteInbox(c.req.param("id"))
  return deleted ? c.json({ ok: true }) : c.json(unknownInbox, 404)
})

type InboxContext = Context<{ Bindings: RealtimeBindings }>

const hub = (c: InboxContext) => userHub(c.env, c.req.param("userId")!, c.req.raw)

const unknownInbox = { error: "unknown inbox" }

const targetPart = z.string().min(1).max(200)

const routeKey = z.string().regex(/^[0-9a-f]{64}$/)

const RouteBody = z
  .object({
    key: routeKey.optional(),
    keys: z.array(routeKey).min(1).max(MAX_ROUTE_KEYS).optional()
  })
  .refine((body) => body.key !== undefined || body.keys !== undefined)

const routeKeysOf = (body: z.infer<typeof RouteBody>): string[] =>
  body.keys ?? (body.key === undefined ? [] : [body.key])

const InboxTargetBody = z.object({
  plugin: targetPart,
  accountId: z.string().max(200),
  ingress: targetPart
})
