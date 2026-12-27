import { SandboxDeviceRequest } from "@codevisor/api"
import { parseRecipient, type SealedRecipient } from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { SandboxFailure } from "./errors.js"
import { restoreInlineBody } from "./inline-archive.js"
import {
  openSandboxRequest,
  requireConsent,
  sandboxBody,
  settledSandboxRequest
} from "./settings-routes.js"

export const sandboxArchiveRoutes = new Hono<{ Bindings: CloudEnv }>()

const DEVICE_ID = /^[A-Za-z0-9-]{1,64}$/
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/
const MAX_NEW_RECIPIENTS = 50

const RecipientsRequest = Schema.Struct({ recipients: Schema.Array(Schema.Unknown) })

sandboxArchiveRoutes.put("/api/sandbox-devices/:deviceId", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services } = await withoutConnectedAgents(c)
    if (caller.deviceId !== undefined) {
      throw new SandboxFailure(403, "Machines are reached through their own keys")
    }
    await requireConsent(services, caller.userId)
    const deviceId = c.req.param("deviceId")
    const { publicKey, name } = await sandboxBody(c, SandboxDeviceRequest)
    if (!DEVICE_ID.test(deviceId) || !PUBLIC_KEY.test(publicKey) || (name?.length ?? 0) > 120) {
      throw new SandboxFailure(400, "That device isn't valid")
    }
    await services.store.putDevice(caller.userId, {
      deviceId,
      publicKey,
      ...(name === undefined ? {} : { name })
    })
    return c.body(null, 204)
  })
)

sandboxArchiveRoutes.get("/api/sandbox-devices", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services } = await withoutConnectedAgents(c)
    return c.json({ devices: await services.store.devices(caller.userId) })
  })
)

sandboxArchiveRoutes.get("/api/sandbox-archives/:sandboxId", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services } = await withoutConnectedAgents(c)
    const stored = await services.store.archive(caller.userId, c.req.param("sandboxId"))
    if (stored === undefined) throw new SandboxFailure(404, "No saved package for that sandbox")
    return c.json({
      sealed: await restoreInlineBody(
        c.env.DB,
        services.runtime.archiveObjects,
        caller.userId,
        c.req.param("sandboxId"),
        stored
      )
    })
  })
)

sandboxArchiveRoutes.post(
  "/api/sandbox-archives/:sandboxId/recipients",
  bodyLimit({ maxSize: 64_000 }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { caller, services } = await withoutConnectedAgents(c)
      const { recipients } = await sandboxBody(c, RecipientsRequest)
      if (recipients.length > MAX_NEW_RECIPIENTS) {
        throw new SandboxFailure(400, "Too many devices at once")
      }
      const added = await services.store.addArchiveRecipients(
        caller.userId,
        c.req.param("sandboxId"),
        recipients.map(validRecipient)
      )
      if (added === undefined) throw new SandboxFailure(404, "No saved package for that sandbox")
      return c.json({ added })
    })
)

const validRecipient = (raw: unknown): SealedRecipient => {
  try {
    const recipient = parseRecipient(raw)
    if (!DEVICE_ID.test(recipient.deviceId)) throw new Error("bad device")
    return recipient
  } catch {
    throw new SandboxFailure(400, "That device's key isn't valid")
  }
}

const withoutConnectedAgents = async (c: Parameters<typeof openSandboxRequest>[0]) => {
  const opened = await openSandboxRequest(c)
  if (opened.caller.connectedAgent !== undefined) {
    throw new SandboxFailure(403, "Connected agents can't reach saved sandbox chats or devices")
  }
  return opened
}
