import { Hono } from "hono"

import type { CloudEnv } from "../env.js"
import { machineCallerOf } from "./caller.js"
import { machineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { sandboxRecords, type StoredSandbox } from "./records.js"
import { runnerHost } from "./runner-setup.js"
import { sandboxServices } from "./services.js"
import { requireConsent, settledSandboxRequest } from "./settings-routes.js"

export const runnerSkillRoutes = new Hono<{ Bindings: CloudEnv }>()

runnerSkillRoutes.get("/api/machine/sandboxes/:sandboxId/skills/:hash?", (c) =>
  settledSandboxRequest(c, async () => {
    const environment = await runnerEnvironment(c.env, c.req.raw.headers, c.req.param("sandboxId"))
    const skills = await environment.skills()
    const hash = c.req.param("hash")
    if (hash === undefined) return c.json({ skills })

    if (!skills.some((skill) => skill.hash === hash)) throw missingArchive()
    const bytes = await environment.blob(hash)
    if (!bytes) throw missingArchive()

    return c.body(new Uint8Array(bytes), 200, { "content-type": "application/gzip" })
  })
)

const runnerEnvironment = async (env: CloudEnv, headers: Headers, sandboxId: string) => {
  const { userId, deviceId } = await machineCallerOf(env, headers)
  const services = sandboxServices(env)
  await requireConsent(services, userId)

  const sandbox = await sandboxRecords(services.store, userId).get(sandboxId)
  if (!assignedRunner(sandbox, deviceId))
    throw new SandboxFailure(403, "Only the active runner can read saved skills")

  return machineEnvironment(services.store, userId)
}

const assignedRunner = (sandbox: StoredSandbox | undefined, deviceId: string) =>
  !!sandbox?.runner &&
  runnerHost(sandbox, sandbox.platform) &&
  sandbox.deviceId === deviceId &&
  sandbox.state === "ready" &&
  sandbox.power === undefined &&
  !sandbox.cancelled &&
  !sandbox.replacingDevice

const missingArchive = () => new SandboxFailure(404, "No skill has that archive")
