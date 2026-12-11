import { GitSignIn } from "@codevisor/api"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { decodeSyncEntries, machineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import {
  openSandboxRequest,
  requireConsent,
  sandboxBody,
  settledSandboxRequest
} from "./settings-routes.js"

export const sandboxEnvironmentRoutes = new Hono<{ Bindings: CloudEnv }>()

const MAX_NAMESPACE_BYTES = 16 * 1024 * 1024
const MAX_BLOB_BYTES = 64 * 1024 * 1024

const opened = async (c: Parameters<typeof openSandboxRequest>[0]) => {
  const { caller, services } = await openSandboxRequest(c)
  await requireConsent(services, caller.userId)
  return machineEnvironment(services.store, caller.userId)
}

sandboxEnvironmentRoutes.get("/api/sandbox-environment", (c) =>
  settledSandboxRequest(c, async () => c.json(await (await opened(c)).status()))
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/namespaces/:namespace",
  bodyLimit({ maxSize: MAX_NAMESPACE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const environment = await opened(c)
      const raw: unknown = await c.req.json().catch(() => undefined)
      const entries =
        typeof raw === "object" && raw !== null && "entries" in raw ? raw.entries : undefined
      const changed = await environment.merge(c.req.param("namespace"), decodeSyncEntries(entries))
      return c.json({ changed })
    })
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/blobs/:hash",
  bodyLimit({ maxSize: MAX_BLOB_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const environment = await opened(c)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.length === 0) throw new SandboxFailure(400, "That skill blob is empty")
      await environment.putBlob(c.req.param("hash"), bytes)
      return c.body(null, 204)
    })
)

sandboxEnvironmentRoutes.put("/api/sandbox-environment/git", bodyLimit({ maxSize: 256_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const environment = await opened(c)
    const request = await sandboxBody(c, Schema.Struct({ signIns: Schema.Array(GitSignIn) }))
    await environment.replaceGitSignIns(request.signIns)
    return c.body(null, 204)
  })
)
