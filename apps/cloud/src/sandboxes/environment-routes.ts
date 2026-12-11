import { GitSignIn, UploadProjectsRequest } from "@codevisor/api"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { accountProjects } from "./agent-routes.js"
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

type EnvironmentContext = Parameters<typeof openSandboxRequest>[0]

const opened = async (c: EnvironmentContext) => {
  const { caller, services } = await openSandboxRequest(c)
  await requireConsent(services, caller.userId)
  return { caller, environment: machineEnvironment(services.store, caller.userId) }
}

const machineWriting = async (c: EnvironmentContext) => {
  const { caller, environment } = await opened(c)
  if (caller.deviceId === undefined) {
    throw new SandboxFailure(403, "Only a machine uploads what new machines receive")
  }
  return { deviceId: caller.deviceId, environment }
}

sandboxEnvironmentRoutes.get("/api/sandbox-environment", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, environment } = await opened(c)
    return c.json(await environment.status(caller.deviceId))
  })
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/namespaces/:namespace",
  bodyLimit({ maxSize: MAX_NAMESPACE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { environment } = await machineWriting(c)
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
      const { environment } = await machineWriting(c)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.length === 0) throw new SandboxFailure(400, "That skill blob is empty")
      await environment.putBlob(c.req.param("hash"), bytes)
      return c.body(null, 204)
    })
)

sandboxEnvironmentRoutes.put("/api/sandbox-environment/git", bodyLimit({ maxSize: 256_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { environment } = await machineWriting(c)
    const request = await sandboxBody(c, Schema.Struct({ signIns: Schema.Array(GitSignIn) }))
    await environment.replaceGitSignIns(request.signIns)
    return c.body(null, 204)
  })
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/projects",
  bodyLimit({ maxSize: MAX_NAMESPACE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { deviceId, environment } = await machineWriting(c)
      const request = await sandboxBody(c, UploadProjectsRequest)
      await environment.replaceProjects(deviceId, request.projects)
      return c.body(null, 204)
    })
)

sandboxEnvironmentRoutes.get("/api/sandbox-projects", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    return c.json({ projects: await accountProjects(context) })
  })
)

sandboxEnvironmentRoutes.get("/api/sandbox-skills", (c) =>
  settledSandboxRequest(c, async () => {
    const { environment } = await opened(c)
    return c.json({ skills: await environment.skills() })
  })
)

sandboxEnvironmentRoutes.get("/api/sandbox-skills/:hash", (c) =>
  settledSandboxRequest(c, async () => {
    const { environment } = await opened(c)
    const hash = c.req.param("hash")
    const listed = (await environment.skills()).some((skill) => skill.hash === hash)
    if (!listed) throw new SandboxFailure(404, "No skill has that archive")
    const bytes = await environment.blob(hash)
    if (bytes === undefined) throw new SandboxFailure(404, "No skill has that archive")
    return c.body(new Uint8Array(bytes), 200, { "content-type": "application/gzip" })
  })
)
