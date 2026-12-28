import { Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import type { CloudEnv } from "../env.js"
import { machineCallerOf } from "./caller.js"
import { machineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { sandboxRecords, type StoredSandbox } from "./records.js"
import { runnerGitToken, runnerHost } from "./runner-setup.js"
import { sandboxServices } from "./services.js"
import { requireConsent, sandboxBody, settledSandboxRequest } from "./settings-routes.js"

export const runnerGitRoutes = new Hono<{ Bindings: CloudEnv }>()

const GitProject = Schema.Struct({
  projectId: Schema.NonEmptyString,
  repoUrl: Schema.NonEmptyString
})

runnerGitRoutes.post(
  "/api/machine/sandboxes/:id/git-credential",
  bodyLimit({ maxSize: 8192 }),
  (c) =>
    settledSandboxRequest(c, async () => {
      const { userId, deviceId } = await machineCallerOf(c.env, c.req.raw.headers)
      const services = sandboxServices(c.env)
      await requireConsent(services, userId)

      const project = await sandboxBody(c, GitProject)
      const sandbox = await sandboxRecords(services.store, userId).existing(c.req.param("id"))
      if (!assigned(sandbox, deviceId, project))
        throw new SandboxFailure(403, "Only the active runner can use this repository")

      const environment = machineEnvironment(services.store, userId)
      const gitToken = await runnerGitToken(environment, sandbox.repoUrl)
      if (!gitToken) return c.body(null, 204)
      return c.json({ gitToken })
    })
)

const assigned = (sandbox: StoredSandbox, deviceId: string, project: typeof GitProject.Type) =>
  runnerHost(sandbox, sandbox.platform) &&
  sandbox.state === "ready" &&
  sandbox.power === undefined &&
  !sandbox.cancelled &&
  !sandbox.replacingDevice &&
  sandbox.deviceId === deviceId &&
  sandbox.runner?.projectId === project.projectId &&
  sandbox.repoUrl === project.repoUrl
