import { CredentialCommand, decode } from "@codevisor/api"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "./env.js"
import { userHub } from "./location-hint.js"
import { verifyMachineKey } from "./machine-keys.js"

export const credentialRoutes = new Hono<{ Bindings: CloudEnv }>()

credentialRoutes.post(
  "/api/machine/credentials/:id",
  bodyLimit({ maxSize: 100_000 }),
  async (c) => {
    const id = c.req.param("id")
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(id)) return c.json({ error: "invalid credential id" }, 400)
    const key = c.req.header("x-api-key")
    if (key === undefined) return c.json({ error: "missing credential" }, 401)
    const machine = await verifyMachineKey(c.env, key)
    if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)
    const expectedAccount = c.req.header("x-codevisor-account")
    if (expectedAccount !== undefined && expectedAccount !== machine.userId) {
      return c.json({ error: "credential belongs to another account" }, 409)
    }
    const raw = await c.req.text()
    let command: CredentialCommand
    try {
      command = decode(CredentialCommand)(JSON.parse(raw))
      if ("operationId" in command && !/^[a-zA-Z0-9_-]{16,100}$/.test(command.operationId))
        throw new Error()
      if (
        "generation" in command &&
        (!Number.isSafeInteger(command.generation) || command.generation < 1)
      )
        throw new Error()
      if ("sealed" in command && (command.sealed.length < 40 || command.sealed.length > 90_000))
        throw new Error()
    } catch {
      return c.json({ error: "invalid credential command" }, 400)
    }
    const hub = userHub(c.env, machine.userId, c.req.raw.cf)
    c.header("Cache-Control", "no-store")
    c.header("X-Codevisor-Account", machine.userId)
    return c.json(await hub.credentialCommand(id, machine.deviceId, command))
  }
)
