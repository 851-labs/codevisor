import {
  ApplyGitSignInsRequest,
  FEATURE_FLAGS_NAMESPACE,
  SHARED_ACCOUNTS_NAMESPACE,
  UploadProjectsRequest
} from "@codevisor/api"
import { lockUser } from "@codevisor/cloud-db"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { accountProjects } from "./agent-routes.js"
import { isPerson, machineCallerOf, type Caller } from "./caller.js"
import { activeAssignment, assignedIntegrations } from "./environment-integrations.js"
import {
  clientGitSignIns,
  clientSignIn,
  savePlugin,
  saveSignIn,
  setupSummary,
  validateClientProjects
} from "./environment-setup.js"
import { decodeSyncEntries, machineEnvironment, type MachineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { CLOUD_CREATOR } from "./manager-deps.js"
import { sandboxRecords } from "./records.js"
import { sandboxServices } from "./services.js"
import {
  openSandboxRequest,
  requireConsent,
  sandboxBody,
  settledSandboxRequest
} from "./settings-routes.js"
import { seedSandboxCredential } from "./token-routes.js"

export const sandboxEnvironmentRoutes = new Hono<{ Bindings: CloudEnv }>()

const MAX_NAMESPACE_BYTES = 16 * 1024 * 1024
const MAX_BLOB_BYTES = 64 * 1024 * 1024
const setupLimit = bodyLimit({ maxSize: 64_000 })

type EnvironmentContext = Parameters<typeof openSandboxRequest>[0]

const opened = async (c: EnvironmentContext) => {
  const { caller, services, context } = await openSandboxRequest(c)
  await requireConsent(services, caller.userId)
  return { caller, services, environment: context.deps.environment, manager: context.manager }
}

const machineWriting = async (c: EnvironmentContext) => {
  const request = await opened(c)
  if (request.caller.deviceId === undefined) {
    throw new SandboxFailure(403, "Only a machine uploads what new machines receive")
  }
  return request
}

export const personWriting = async (c: EnvironmentContext) => {
  const request = await opened(c)
  if (!isPerson(request.caller))
    throw new SandboxFailure(403, "Only you can configure sign-ins and plugins in the app")
  return request
}

const writerId = (caller: Caller) => {
  if (isPerson(caller)) return CLOUD_CREATOR
  if (!caller.deviceId || caller.deviceId === CLOUD_CREATOR)
    throw new SandboxFailure(403, "Only you or your machines can update the environment")
  return caller.deviceId
}

export const writeEnvironment = <T>(
  env: CloudEnv,
  userId: string,
  write: (environment: MachineEnvironment) => Promise<T>
) =>
  env.DB.transaction(async (tx) => {
    await lockUser(tx, userId)
    const services = sandboxServices({ ...env, DB: tx })
    await requireConsent(services, userId)
    return write(machineEnvironment(services.store, userId))
  })

sandboxEnvironmentRoutes.get("/api/machine/sandboxes/:id/environment", (c) =>
  settledSandboxRequest(c, async () => {
    const { userId, deviceId } = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    await requireConsent(services, userId)
    const records = sandboxRecords(services.store, userId)
    const assigned = activeAssignment(await records.list(), deviceId)
    if (!assigned.runner || assigned.id !== c.req.param("id"))
      throw new SandboxFailure(403, "Only the assigned runner can read this environment")

    const environment = machineEnvironment(services.store, userId)
    const { namespaces } = await assignedIntegrations(environment, userId, deviceId)
    if (c.req.query("include") !== FEATURE_FLAGS_NAMESPACE) return c.json({ namespaces })

    const entries = await environment.entries(FEATURE_FLAGS_NAMESPACE)
    return c.json({
      namespaces: [...namespaces, { namespace: FEATURE_FLAGS_NAMESPACE, entries }]
    })
  })
)

sandboxEnvironmentRoutes.get("/api/sandbox-environment", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, environment } = await opened(c)
    if (!isPerson(caller)) return c.json(await environment.status(caller.deviceId))
    const status = await environment.status(CLOUD_CREATOR)
    return c.json({ ...status, ...(await setupSummary(environment)) })
  })
)

sandboxEnvironmentRoutes.put("/api/sandbox-environment/sign-ins/:harnessId", setupLimit, (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, manager } = await personWriting(c)
    const now = services.runtime.clock.now()
    const raw: unknown = await c.req.json().catch(() => undefined)
    const signIn = clientSignIn(c.req.param("harnessId"), raw, now)
    const account = await writeEnvironment(c.env, caller.userId, (environment) =>
      saveSignIn(
        environment,
        signIn,
        (previous) =>
          seedSandboxCredential(c.env, services, caller.userId, signIn.bundle, previous),
        now
      )
    )
    services.runtime.detach(manager.refreshAccounts())
    return c.json(account)
  })
)

sandboxEnvironmentRoutes.put("/api/sandbox-environment/plugins/:name", setupLimit, (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services } = await personWriting(c)
    const raw: unknown = await c.req.json().catch(() => undefined)
    const plugin = await writeEnvironment(c.env, caller.userId, (environment) =>
      savePlugin(environment, c.req.param("name"), raw, services.runtime.clock.now())
    )
    return c.json(plugin)
  })
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/namespaces/:namespace",
  bodyLimit({ maxSize: MAX_NAMESPACE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { caller, services, manager } = await machineWriting(c)
      const raw: unknown = await c.req.json().catch(() => undefined)
      const entries =
        typeof raw === "object" && raw !== null && "entries" in raw ? raw.entries : undefined
      const incoming = decodeSyncEntries(entries)
      const namespace = c.req.param("namespace")
      const changed = await writeEnvironment(c.env, caller.userId, (environment) =>
        environment.merge(namespace, incoming)
      )
      if (changed > 0 && namespace === SHARED_ACCOUNTS_NAMESPACE)
        services.runtime.detach(manager.refreshAccounts())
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
    const { caller } = await opened(c)
    const id = writerId(caller)
    const request = await sandboxBody(c, ApplyGitSignInsRequest)
    let signIns = request.signIns
    if (id === CLOUD_CREATOR) signIns = clientGitSignIns(signIns)
    await writeEnvironment(c.env, caller.userId, (environment) =>
      environment.replaceGitSignIns(signIns)
    )
    return c.body(null, 204)
  })
)

sandboxEnvironmentRoutes.put(
  "/api/sandbox-environment/projects",
  bodyLimit({ maxSize: MAX_NAMESPACE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { caller, environment } = await opened(c)
      const deviceId = writerId(caller)
      const request = await sandboxBody(c, UploadProjectsRequest)
      if (deviceId === CLOUD_CREATOR) validateClientProjects(request.projects)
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
