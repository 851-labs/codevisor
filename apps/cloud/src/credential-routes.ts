import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "./env.js"
import { verifyMachineKey } from "./machine-keys.js"
import { forwardToRealtime } from "./realtime-forward.js"

export const credentialRoutes = new Hono<{ Bindings: CloudEnv }>()

credentialRoutes.post(
  "/api/machine/credentials/:id",
  bodyLimit({ maxSize: 100_000 }),
  async (c) => {
    if (!credentialId.test(c.req.param("id")))
      return c.json({ error: "invalid credential id" }, 400)
    const key = c.req.header("x-api-key")
    if (key === undefined) return c.json({ error: "missing credential" }, 401)
    const machine = await verifyMachineKey(c.env, key)
    if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)
    const expectedAccount = c.req.header("x-codevisor-account")
    if (expectedAccount !== undefined && expectedAccount !== machine.userId) {
      return c.json({ error: "credential belongs to another account" }, 409)
    }
    const path = `/credentials/${encodeURIComponent(c.req.param("id"))}`
    const owner = `?owner=${encodeURIComponent(machine.deviceId)}`
    const response = await forwardToRealtime(c, machine.userId, path, owner)
    response.headers.set("Cache-Control", "no-store")
    if (response.ok) response.headers.set("X-Codevisor-Account", machine.userId)
    return response
  }
)

const credentialId = /^[a-zA-Z0-9_-]{16,100}$/
