import { z } from "zod"

import { assignedWorkspace, type SessionAccess } from "../chats/machine-session.js"
import { assertOpenAgent } from "../chats/runner-agent-archive.js"
import { assignedSession } from "../chats/runner-agent-assignment.js"
import type { CloudEnv } from "../env.js"
import { machineEnvironment } from "./environment.js"
import { SandboxFailure } from "./errors.js"
import { parseStoredSandbox } from "./records.js"
import { enabledPlugins, pluginByName } from "./runner-plugins-catalog.js"
import { runnerHost } from "./runner-setup.js"
import { sandboxServices } from "./services.js"
import { requireConsent } from "./settings-routes.js"

const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("catalog") }),
  z.strictObject({ action: z.literal("describe"), plugin: z.string().trim().min(1) }),
  z.strictObject({
    action: z.literal("call"),
    plugin: z.uuid(),
    tool: z.string().min(1),
    arguments: z.record(z.string(), z.unknown())
  })
])

export const runnerPlugins = async (
  env: CloudEnv,
  access: SessionAccess,
  raw: unknown,
  signal?: AbortSignal
) => {
  const parsed = operation.safeParse(raw)
  if (!parsed.success) throw new SandboxFailure(400, "Invalid plugin request")
  const input = parsed.data
  const services = sandboxServices(env)
  await requireConsent(services, access.userId)
  await requireActiveRunner(env, access)
  signal?.throwIfAborted()

  const { userId, deviceId } = access
  const environment = machineEnvironment(services.store, userId)
  const plugins = await enabledPlugins(environment, userId, deviceId)
  const { pluginOperations } = await import("./runner-plugins-mcp.js")
  const mcp = pluginOperations(env, services, userId, signal)
  if (input.action === "catalog") return mcp.catalog(plugins)
  if (input.action === "describe") return mcp.describe(pluginByName(plugins, input.plugin))

  const plugin = plugins.find(({ id }) => id === input.plugin)
  if (!plugin) throw new SandboxFailure(404, "No such enabled plugin")
  return mcp.call(plugin, input.tool, input.arguments)
}

const requireActiveRunner = (env: CloudEnv, access: SessionAccess) =>
  env.DB.transaction(async (tx) => {
    const { session, workspaceId } = await assignedSession(tx, access)
    assertOpenAgent(session)
    const workspace = await assignedWorkspace(tx, access.userId, access.deviceId)
    if (!workspace || workspace.id !== workspaceId) throw inactive()

    const sandbox = parseStoredSandbox(workspace.record)
    const active =
      runnerHost(sandbox, sandbox.platform) &&
      sandbox.runner &&
      sandbox.state === "ready" &&
      !sandbox.power &&
      !sandbox.replacingDevice &&
      !sandbox.cancelled
    if (!active) throw inactive()
  })

const inactive = () => new SandboxFailure(403, "This runner isn't active")
