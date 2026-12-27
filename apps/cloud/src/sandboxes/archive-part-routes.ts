import { parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { machineCallerOf } from "./caller.js"
import { SandboxFailure } from "./errors.js"
import { sandboxRecords } from "./records.js"
import { sandboxServices } from "./services.js"
import { sandboxBody, settledSandboxRequest } from "./settings-routes.js"

export const archivePartRoutes = new Hono<{ Bindings: CloudEnv }>()
const root = "/api/machine/sandbox-archive/:sandboxId"
const partPath = root + "/parts/:digest"
const maxPartBytes = 4 * 1024 * 1024 + 28
const maxManifestBytes = 16 * 1024 * 1024
const manifest = Schema.Struct({ sealed: Schema.String, parts: Schema.Array(Schema.String) })
const validDigest = (value: string) => /^[0-9a-f]{64}$/.test(value)

archivePartRoutes.get(root + "/parts", (c) =>
  settledSandboxRequest(c, async () => {
    const { store, userId, sandboxId } = await writer(c)
    return c.json({ parts: await store.parts.available(userId, sandboxId) })
  })
)

archivePartRoutes.put(partPath, bodyLimit({ maxSize: maxPartBytes }), (c) =>
  settledSandboxRequest(c, async () => {
    const { store, userId, sandboxId, objects } = await writer(c)
    const digest = c.req.param("digest")
    const bytes = await c.req.arrayBuffer()
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")
    if (bytes.byteLength < 28 || actual !== digest)
      throw new SandboxFailure(400, "Damaged archive upload")
    await store.parts.upload(userId, sandboxId, digest, new Uint8Array(bytes), objects)
    return c.body(null, 204)
  })
)

archivePartRoutes.put(root + "/manifest", bodyLimit({ maxSize: maxManifestBytes }), (c) =>
  settledSandboxRequest(c, async () => {
    const { store, userId, sandboxId } = await writer(c)
    const { sealed, parts } = await sandboxBody(c, manifest)
    if (!parts.every(validDigest)) throw new SandboxFailure(400, "Invalid archive file list")
    try {
      if (!parseSealedPackage(sealed).recipients.length) throw new Error("No recipients")
    } catch {
      throw new SandboxFailure(400, "Invalid encrypted archive")
    }
    await store.putArchive(userId, sandboxId, sealed, parts)
    return c.body(null, 204)
  })
)

archivePartRoutes.get(partPath, (c) =>
  settledSandboxRequest(c, async () => {
    const { userId, deviceId, store, objects, sandboxId } = await machine(c)
    const bytes = await store.parts.read(
      userId,
      sandboxId,
      deviceId,
      c.req.param("digest") ?? "",
      objects
    )
    return c.body(Uint8Array.from(bytes), 200, { "Content-Type": "application/octet-stream" })
  })
)

const machine = async (c: Context<{ Bindings: CloudEnv }>) => {
  const sandboxId = c.req.param("sandboxId")
  if (!sandboxId) throw new SandboxFailure(400, "Missing sandbox")
  const caller = await machineCallerOf(c.env, c.req.raw.headers)
  const { store, runtime } = sandboxServices(c.env)
  const objects = runtime.archiveObjects
  if (!objects) throw new SandboxFailure(503, "Sandbox file storage is unavailable")
  return { ...caller, sandboxId, store, objects }
}

const writer = async (c: Context<{ Bindings: CloudEnv }>) => {
  const session = await machine(c)
  const { store, userId, deviceId, sandboxId } = session
  const box = await sandboxRecords(store, userId).existing(sandboxId)
  if (
    box.deviceId !== deviceId ||
    box.runner ||
    (!["ready", "destroying"].includes(box.state) && box.setupAction !== "restored")
  )
    throw new SandboxFailure(403, "Only the active sandbox can upload its archive")
  return session
}
