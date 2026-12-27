import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { RealtimeBindings } from "./env.js"

export const internalArchives = new Hono<{ Bindings: RealtimeBindings }>()
const route = "/sandbox-archives/:key"
const limit = 8 * 1024 * 1024

internalArchives.use(route, async (c, next) => {
  const secret = c.env.FORWARD_SECRET
  if (secret && c.req.header("x-codevisor-archive") !== secret) return c.body(null, 401)
  if (!secret && c.env.DEV_AUTH !== "1") return c.body(null, 503)
  if (!c.env.SANDBOX_ARCHIVES) return c.body(null, 503)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(c.req.param("key") ?? ""))
    return c.body(null, 400)
  c.header("Cache-Control", "private, no-store")
  return next()
})

const objectName = (key: string) => "v2/" + key

internalArchives.put(route, bodyLimit({ maxSize: limit }), async (c) => {
  const bytes = await c.req.arrayBuffer()
  if (!bytes.byteLength || bytes.byteLength > limit) return c.body(null, 400)
  await c.env.SANDBOX_ARCHIVES!.put(objectName(c.req.param("key")), bytes)
  return c.body(null, 204)
})
internalArchives.get(route, async (c) => {
  const file = await c.env.SANDBOX_ARCHIVES!.get(objectName(c.req.param("key")))
  if (!file) return c.body(null, 404)
  return new Response(file.body, {
    headers: { "content-type": "application/octet-stream", "cache-control": "private, no-store" }
  })
})
internalArchives.delete(route, async (c) => {
  await c.env.SANDBOX_ARCHIVES!.delete(objectName(c.req.param("key")))
  return c.body(null, 204)
})
