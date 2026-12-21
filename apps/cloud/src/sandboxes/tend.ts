import type { Sandbox } from "@codevisor/api"
import { pauseAfterMs, type SandboxProvider } from "@codevisor/sandboxes/core"

import { messageOf } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { startSandbox, stopSandbox } from "./power.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"
import { destroySandbox } from "./teardown.js"
import { linkedWorkspaceArchived } from "./workspace-archive.js"

const MINUTE = 60 * 1000
const CYCLE_MARGIN_MS = 30 * MINUTE
const KEEP_ALIVE_HORIZON_MS = 60 * MINUTE
const REFRESH_BELOW_MS = 20 * MINUTE
const BACKSTOP_SLACK_MS = 5 * MINUTE
const RUNNING_TURN_STATES: ReadonlySet<unknown> = new Set(["working", "waitingForUser"])

export const tendSandbox = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if (sandbox.state !== "ready") return
  if (sandbox.power !== undefined) return
  const providerMachineId = sandbox.providerMachineId
  if (providerMachineId === undefined) return
  const { provider, options } = await connectFor(deps, sandbox)
  const status = await provider.status(providerMachineId)
  if (status.state === "gone") {
    await deps.records.put({
      ...sandbox,
      state: "failed",
      error: "The provider no longer has this sandbox"
    })
    return
  }
  if (status.state === "stopped") {
    await deps.records.put({ ...sandbox, power: "paused" })
    return
  }
  const reach = sandboxReach(provider, sandbox)
  const archived = await linkedWorkspaceArchived(reach, sandbox).catch(async (cause: unknown) => {
    await deps.log(sandbox.id, [`Checking the workspace failed: ${messageOf(cause)}`])
    return false
  })
  if (archived) {
    await destroySandbox(deps, sandbox, "workspace")
    return
  }
  const now = deps.services.runtime.clock.now()
  const busy = await provider.pausing?.busy?.(providerMachineId)
  const lastActive = Math.max(
    busy ? now : 0,
    await activityOf(reach, now),
    timeOf(sandbox.lastActiveAt),
    timeOf(sandbox.workspaceOpenedAt),
    timeOf(sandbox.createdAt)
  )
  const noted =
    lastActive > timeOf(sandbox.lastActiveAt)
      ? { ...sandbox, lastActiveAt: new Date(lastActive).toISOString() }
      : sandbox
  if (noted !== sandbox) await deps.records.put(noted)
  const limit = pauseAfterMs(options)
  if (limit !== undefined && now - lastActive >= limit) {
    await stopSandbox(deps, noted)
    return
  }
  const keepAlive = provider.pausing?.keepAlive
  const expiresAt = timeOf(noted.expiresAt)
  if (keepAlive === undefined) {
    if (expiresAt !== 0 && expiresAt - now < CYCLE_MARGIN_MS) await cycle(deps, noted)
    return
  }
  const idleDeadline =
    limit === undefined ? Number.POSITIVE_INFINITY : lastActive + limit + BACKSTOP_SLACK_MS
  const extended = await extendActiveLease(provider, noted, now, idleDeadline)
  if (extended !== undefined) await deps.records.put({ ...noted, expiresAt: extended })
}

export const extendActiveLease = async (
  provider: SandboxProvider,
  sandbox: Sandbox,
  now: number,
  idleDeadline = Number.POSITIVE_INFINITY
): Promise<string | undefined> => {
  const keepAlive = provider.pausing?.keepAlive
  if (!keepAlive || !sandbox.providerMachineId) return undefined
  const until = Math.min(now + KEEP_ALIVE_HORIZON_MS, idleDeadline)
  const expiresAt = timeOf(sandbox.expiresAt)
  if (expiresAt !== 0 && (expiresAt >= until || expiresAt - now >= REFRESH_BELOW_MS))
    return undefined
  return keepAlive(sandbox.providerMachineId, until)
}

const cycle = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  await deps.log(sandbox.id, [`Renewing ${sandbox.name} before its provider's time limit`])
  try {
    await startSandbox(deps, await stopSandbox(deps, sandbox))
  } catch (cause) {
    await deps.log(sandbox.id, [`Renewing ${sandbox.name} failed: ${messageOf(cause)}`])
  }
}

const activityOf = async (reach: SandboxReach, now: number): Promise<number> => {
  const listed = await reach.invoke("codevisor.agents.list", {}).catch(() => undefined)
  const items = field(listed, "items")
  const agents = Array.isArray(items) ? items : []
  if (agents.some((agent: unknown) => RUNNING_TURN_STATES.has(field(agent, "state")))) return now
  const commands = await reach.invoke("codevisor.shell.activity", {}).catch(() => undefined)
  const running = field(commands, "running")
  if (typeof running === "number" && running > 0) return now
  const commandsAt = field(commands, "lastActiveAt")
  return Math.max(
    timeOf(typeof commandsAt === "string" ? commandsAt : undefined),
    ...agents.map((agent: unknown) => {
      const updatedAt = field(agent, "updatedAt")
      return timeOf(typeof updatedAt === "string" ? updatedAt : undefined)
    })
  )
}

const timeOf = (iso: string | undefined): number => {
  const time = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isNaN(time) ? 0 : time
}
