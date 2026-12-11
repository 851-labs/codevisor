import type { CreateSandboxRequest } from "@codevisor/api"

import type { SandboxSetupPublisher } from "../infra/sandbox-setup-log.js"
import type { Sandboxes } from "../infra/sandboxes.js"
import { appendAndPublish, writeJson } from "../server-context.js"
import type { RouteContext } from "./route-context.js"

export const createSandboxHere = async (
  route: RouteContext,
  sandboxes: Sandboxes,
  body: CreateSandboxRequest
): Promise<boolean> => {
  writeJson(route.response, 202, await sandboxes.create(body, setupPublisher(route)))
  return true
}

export const setupPublisher =
  (route: RouteContext): SandboxSetupPublisher =>
  async (log) => {
    await appendAndPublish(route.services.db, route.fanout, "sandbox.setup", log.machineId, log)
  }
