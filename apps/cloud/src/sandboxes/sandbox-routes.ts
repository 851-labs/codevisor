import {
  ChooseSandboxHarnessRequest,
  ClaimSandboxWorkspaceRequest,
  CreateSandboxRequest,
  DEFAULT_SANDBOX_WAIT_TIMEOUT_MS,
  isCloudHostedSandboxProvider,
  RecordSandboxAgentRequest,
  Sandbox,
  SandboxProfile,
  WaitForSandboxRequest
} from "@codevisor/api"
import { parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { machineIdOf, withProjectSource } from "./agent-routes.js"
import { isPerson, machineCallerOf } from "./caller.js"
import { SandboxFailure } from "./errors.js"
import { retainInlineChats, restoreInlineBody } from "./inline-archive.js"
import { withJoinedDevices, withKeptPackages } from "./joined-devices.js"
import { managerContext } from "./manager-context.js"
import { CLOUD_CREATOR } from "./manager-deps.js"
import { runnerUpdateInfo } from "./runner-update.js"
import { sandboxServices } from "./services.js"
import {
  openSandboxRequest,
  requireConsent,
  sandboxBody,
  settledSandboxRequest
} from "./settings-routes.js"
import { workspaceFor } from "./workspace-recovery.js"

export const sandboxRoutes = new Hono<{ Bindings: CloudEnv }>()

const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const ARCHIVE_CLAIM_MS = 10 * 60 * 1000

const sealedFor = (sealed: string, deviceId: string): boolean => {
  try {
    return parseSealedPackage(sealed).recipients.some(
      (recipient) => recipient.deviceId === deviceId
    )
  } catch {
    return false
  }
}

const ImportRequest = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      provider: Schema.String,
      label: Schema.optional(Schema.String),
      identity: Schema.optional(Schema.String),
      values: Schema.Record(Schema.String, Schema.Unknown),
      createdAt: Schema.String
    })
  ),
  profiles: Schema.Array(SandboxProfile),
  sandboxes: Schema.Array(Sandbox)
})

sandboxRoutes.get("/api/sandboxes", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    const joined = await withJoinedDevices(context.deps.account, await context.deps.records.list())
    return c.json(await withKeptPackages(() => services.store.archivedIds(caller.userId), joined))
  })
)

sandboxRoutes.get("/api/sandboxes/:id", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    const joined = await withJoinedDevices(context.deps.account, [
      await context.deps.records.existing(c.req.param("id"))
    ])
    const [sandbox] = await withKeptPackages(
      () => services.store.archivedIds(caller.userId),
      joined
    )
    return c.json(sandbox)
  })
)

sandboxRoutes.get("/api/sandboxes/:id/log", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    const sandbox = await context.deps.records.existing(c.req.param("id"))
    const last = Math.min(Math.max(Number(c.req.query("last") ?? 200) || 200, 1), 2000)
    const stage = sandbox.steps?.at(-1)?.stage ?? "create"
    const lines = await services.store.log(caller.userId, sandbox.id, last)
    return c.json({
      lines: lines.map((entry) => ({
        machineId: sandbox.id,
        stage,
        stream: "stdout",
        line: entry.line
      }))
    })
  })
)

sandboxRoutes.post("/api/sandboxes", bodyLimit({ maxSize: 256_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    const request = await withProjectSource(context, await sandboxBody(c, CreateSandboxRequest))
    if (request.restoreFrom && !isPerson(caller)) {
      const source = await context.deps.records.existing(request.restoreFrom)
      if (source.runner && source.profileId !== request.profileId)
        throw new SandboxFailure(403, "Sign in to move a workspace to another profile")
    }
    return c.json(await context.manager.create(request, caller.deviceId), 201)
  })
)

const RunnerUpdate = Schema.Struct({
  deviceId: Schema.NonEmptyString,
  channel: Schema.Literals(["stable", "alpha"])
})

sandboxRoutes.post("/api/sandboxes/:id/update", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    if (!isPerson(caller)) throw new SandboxFailure(403, "Sign in to manage runner updates")
    const { deviceId, channel } = await sandboxBody(c, RunnerUpdate)
    return c.json(await runnerUpdateInfo(context.deps, c.req.param("id"), deviceId, channel))
  })
)

sandboxRoutes.post("/api/sandboxes/:id/update/apply", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    if (!isPerson(caller)) throw new SandboxFailure(403, "Sign in to manage runner updates")
    const { deviceId, channel } = await sandboxBody(c, RunnerUpdate)
    return c.json(await context.manager.updateRunner(c.req.param("id"), deviceId, channel))
  })
)

sandboxRoutes.post("/api/sandboxes/:id/wake", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    return c.json(await context.manager.start(c.req.param("id")))
  })
)

sandboxRoutes.post("/api/sandboxes/:id/pause", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    return c.json(await context.manager.stop(c.req.param("id")))
  })
)

const ArchiveCheck = Schema.Struct({ deviceId: Schema.String, workspaceId: Schema.String })

sandboxRoutes.post("/api/sandboxes/:id/archive-check", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    if (!isPerson(caller))
      throw new SandboxFailure(403, "Only a signed-in app can request archive checks")
    await requireConsent(services, caller.userId)
    await context.manager.checkArchive(c.req.param("id"), await sandboxBody(c, ArchiveCheck))
    return c.body(null, 204)
  })
)

sandboxRoutes.delete("/api/sandboxes/:id", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    const discardsChats = c.req.query("discardChats") === "true"
    return c.json(await context.manager.destroy(c.req.param("id"), { discardsChats }), 202)
  })
)

sandboxRoutes.post("/api/sandboxes/:id/retry", (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    return c.json(await context.manager.retry(c.req.param("id")), 202)
  })
)

sandboxRoutes.post("/api/sandboxes/:id/wait", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { context } = await openSandboxRequest(c)
    const { timeoutMs } = await sandboxBody(c, WaitForSandboxRequest)
    return c.json(
      await context.manager.wait(c.req.param("id"), timeoutMs ?? DEFAULT_SANDBOX_WAIT_TIMEOUT_MS)
    )
  })
)

sandboxRoutes.put("/api/sandboxes/:id/harness", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { context } = await openSandboxRequest(c)
    const { harnessId } = await sandboxBody(c, ChooseSandboxHarnessRequest)
    return c.json(await context.manager.chooseHarness(c.req.param("id"), harnessId))
  })
)

sandboxRoutes.post("/api/sandboxes/:id/workspace", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { context } = await openSandboxRequest(c)
    const { workspaceId } = await sandboxBody(c, ClaimSandboxWorkspaceRequest)
    return c.json(await context.manager.claimWorkspace(c.req.param("id"), workspaceId))
  })
)

sandboxRoutes.post("/api/sandboxes/:id/agent", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, context } = await openSandboxRequest(c)
    const own = (await context.deps.account.presences()).find(
      (presence) => presence.deviceId === caller.deviceId
    )
    if (own === undefined) {
      throw new SandboxFailure(403, "Only the machine that started this agent can record it")
    }
    const started = await sandboxBody(c, RecordSandboxAgentRequest)
    return c.json(await context.manager.recordAgent(c.req.param("id"), machineIdOf(own), started))
  })
)

sandboxRoutes.post("/api/sandboxes/import", bodyLimit({ maxSize: 4_000_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { caller, services, context } = await openSandboxRequest(c)
    await requireConsent(services, caller.userId)
    const request = await sandboxBody(c, ImportRequest)
    const { store } = services
    for (const account of request.accounts) {
      if ((await store.secret(caller.userId, "provider-account", account.id)) === undefined) {
        await store.putSecret(caller.userId, "provider-account", account.id, account)
      }
    }
    for (const profile of request.profiles) {
      if ((await store.profile(caller.userId, profile.id)) === undefined) {
        await store.putProfile(caller.userId, profile.id, profile)
      }
    }
    let adopted = 0
    for (const sandbox of request.sandboxes) {
      if (!isCloudHostedSandboxProvider(sandbox.provider)) continue
      if ((await context.deps.records.get(sandbox.id)) !== undefined) continue
      const { keptInCloud: _kept, ...adoptedSandbox } = sandbox
      await context.deps.records.put({ ...adoptedSandbox, createdOn: CLOUD_CREATOR })
      adopted += 1
    }
    return c.json({ adopted })
  })
)

sandboxRoutes.post(
  "/api/machine/sandboxes/:id/archive-workspace",
  bodyLimit({ maxSize: 8192 }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const machine = await machineCallerOf(c.env, c.req.raw.headers)
      const services = sandboxServices(c.env)
      await requireConsent(services, machine.userId)
      const { workspaceId } = await sandboxBody(c, ClaimSandboxWorkspaceRequest)
      const { manager } = managerContext(c.env, services, machine.userId)
      await manager.archiveRunnerWorkspace(c.req.param("id"), machine.deviceId, workspaceId)
      return c.body(null, 204)
    })
)

const RunnerBranch = Schema.Struct({
  branch: Schema.NonEmptyString.check(Schema.isMaxLength(1024))
})

sandboxRoutes.put("/api/machine/sandboxes/:id/branch", bodyLimit({ maxSize: 8192 }), (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    await requireConsent(services, machine.userId)
    const { deps } = managerContext(c.env, services, machine.userId)
    const sandbox = await deps.records.existing(c.req.param("id"))
    if (
      !sandbox.runner ||
      sandbox.deviceId !== machine.deviceId ||
      sandbox.createdOn !== CLOUD_CREATOR
    )
      throw new SandboxFailure(403, "Only the active runner can change its workspace branch")
    const { branch } = await sandboxBody(c, RunnerBranch)
    if (branch.startsWith("-") || branch === "HEAD" || /[\s\p{Cc}]/u.test(branch))
      throw new SandboxFailure(400, "Invalid Git branch")
    await workspaceFor(deps, sandbox)
    await services.store.workspaces.rememberBranch(machine.userId, sandbox, branch)
    return c.body(null, 204)
  })
)

sandboxRoutes.post("/api/machine/sandbox-checkpoint", (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    await requireConsent(services, machine.userId)
    const { manager } = managerContext(c.env, services, machine.userId)
    await manager.checkpoint(machine.deviceId)
    return c.body(null, 204)
  })
)

sandboxRoutes.post("/api/machine/sandbox-workspace-deleted", bodyLimit({ maxSize: 4_000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    await requireConsent(services, machine.userId)
    const { workspaceId } = await sandboxBody(c, ClaimSandboxWorkspaceRequest)
    const { manager } = managerContext(c.env, services, machine.userId)
    await manager.workspaceDeleted(machine.deviceId, workspaceId)
    return c.body(null, 204)
  })
)

sandboxRoutes.put(
  "/api/machine/sandbox-archive/:sandboxId",
  bodyLimit({ maxSize: MAX_ARCHIVE_BYTES }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const machine = await machineCallerOf(c.env, c.req.raw.headers)
      const services = sandboxServices(c.env)
      const { deps } = managerContext(c.env, services, machine.userId)
      const sandbox = await deps.records.existing(c.req.param("sandboxId"))
      if (sandbox.deviceId !== machine.deviceId) {
        throw new SandboxFailure(403, "Only the sandbox itself can store its package")
      }
      if (sandbox.runner)
        throw new SandboxFailure(403, "Managed runners cannot upload workspace files")
      const sealed = await c.req.text()
      if (sealed.length === 0) throw new SandboxFailure(400, "That package is empty")
      await services.store.putArchive(machine.userId, sandbox.id, sealed)
      return c.body(null, 204)
    })
)

sandboxRoutes.post("/api/machine/sandbox-archives/:sandboxId/claim", (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    const sandboxId = c.req.param("sandboxId")
    const stored = await services.store.archive(machine.userId, sandboxId)
    if (stored === undefined) throw new SandboxFailure(404, "No saved package for that sandbox")
    if (!sealedFor(stored.sealed, machine.deviceId)) {
      throw new SandboxFailure(403, "That package wasn't sealed for this machine")
    }
    await services.store.workspaces.guardArchive(machine.userId, sandboxId, machine.deviceId)
    const staleBefore = services.runtime.clock.now() - ARCHIVE_CLAIM_MS
    const claimed = await services.store.claimArchive(
      machine.userId,
      sandboxId,
      machine.deviceId,
      staleBefore,
      c.req.query("format") === "2",
      c.req.query("intent") === "import",
      stored.createdAt
    )
    if (claimed === undefined) throw new SandboxFailure(409, "Another machine is saving it")
    const sealed = await restoreInlineBody(
      c.env.DB,
      services.runtime.archiveObjects,
      machine.userId,
      sandboxId,
      claimed
    )
    return c.json({
      ...claimed,
      sealed,
      ...(services.runtime.archiveObjects ? { canRetainChats: true } : {})
    })
  })
)

sandboxRoutes.post("/api/machine/sandbox-archives/:sandboxId/received", (c) =>
  settledSandboxRequest(c, async () => {
    const { userId, deviceId } = await machineCallerOf(c.env, c.req.raw.headers)
    const { store, runtime } = sandboxServices(c.env)
    const id = c.req.param("sandboxId")
    await store.workspaces.guardArchive(userId, id)
    const version = Number(c.req.query("version"))
    if (!Number.isSafeInteger(version)) throw new SandboxFailure(400, "Invalid archive version")
    if (c.req.query("legacy") === "chats") {
      if (!runtime.archiveObjects)
        throw new SandboxFailure(503, "Sandbox file storage is unavailable")
      await retainInlineChats(
        c.env.DB,
        runtime.archiveObjects,
        store.parts,
        userId,
        id,
        deviceId,
        version
      )
    } else await store.parts.received(userId, id, deviceId, version)
    return c.body(null, 204)
  })
)

sandboxRoutes.delete("/api/machine/sandbox-archives/:sandboxId", (c) =>
  settledSandboxRequest(c, async () => {
    const machine = await machineCallerOf(c.env, c.req.raw.headers)
    const services = sandboxServices(c.env)
    const id = c.req.param("sandboxId")
    await services.store.workspaces.guardArchive(machine.userId, id)
    const version = c.req.query("version")
    if (version === undefined) await services.store.parts.finishLegacyImport(machine.userId, id)
    else
      await services.store.parts.finishImport(machine.userId, id, machine.deviceId, Number(version))
    return c.body(null, 204)
  })
)
