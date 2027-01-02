import type { Sandbox } from "@codevisor/api"
import { pauseAfterMs, type SandboxProvider } from "@codevisor/sandboxes/core"

import { refreshSharedAccounts } from "./account-sync.js"
import { followAgent } from "./agent-workspace.js"
import { messageOf } from "./errors.js"
import { connectWithOptions, type ManagerDeps } from "./manager-deps.js"
import { waitsToMove } from "./move.js"
import { startSandbox, stopSandbox } from "./power.js"
import { isStanding, SandboxChanged, type StoredSandbox } from "./records.js"
import { ensureRunner } from "./runner-recovery.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"
import {
  checkpointSandbox,
  destroySandbox,
  finishWaitingDestroy,
  recordBackupFailure
} from "./teardown.js"
import { linkedWorkArchived } from "./workspace-archive.js"

const MINUTE = 60 * 1000
const CYCLE_MARGIN_MS = 30 * MINUTE
const KEEP_ALIVE_HORIZON_MS = 60 * MINUTE
const REFRESH_BELOW_MS = 20 * MINUTE
const BACKSTOP_SLACK_MS = 5 * MINUTE
const MOVE_WHEN_IDLE_MS = 30 * MINUTE
const RUNNING_TURN_STATES: ReadonlySet<unknown> = new Set(["working", "waitingForUser"])

export const lostSandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<StoredSandbox | undefined> => {
  if (sandbox.pausedSnapshot || sandbox.move) return { ...sandbox, power: "paused" }
  const { deviceId } = sandbox
  if (
    deviceId &&
    (await deps.account.presences(sandbox.runner ? "connected" : undefined)).some(
      (machine) => machine.deviceId === deviceId && machine.online
    )
  )
    return undefined
  const { providerMachineId: _gone, restoreFrom: _old, power: _paused, ...lost } = sandbox
  if (
    !sandbox.runner &&
    sandbox.checkpointAt !== undefined &&
    sandbox.workspaceId &&
    deviceId &&
    (await deps.services.store.archiveInfo(deps.userId, sandbox.id))
  ) {
    return { ...lost, power: "paused", restoreFrom: sandbox.id, replacingDevice: deviceId }
  }
  if (sandbox.runner && deviceId)
    return {
      ...lost,
      power: "paused",
      replacingDevice: deviceId,
      hasSavedWork: false,
      cloudRecovery: true
    }
  return {
    ...lost,
    ...(deviceId ? { replacingDevice: deviceId } : {}),
    state: "failed",
    error: "The provider no longer has this sandbox"
  }
}

export const tendLatest = async (
  deps: ManagerDeps,
  id: string
): Promise<StoredSandbox | undefined> => {
  const sandbox = await deps.records.get(id)
  if (sandbox === undefined || !isStanding(sandbox)) return undefined
  const current = { ...deps, records: deps.records.since(sandbox) }
  try {
    if (sandbox.destroyWaitsForDevice !== true) return await tendSandbox(current, sandbox)
    await finishWaitingDestroy(current, sandbox)
    return undefined
  } catch (cause) {
    if (cause instanceof SandboxChanged) return undefined
    throw cause
  }
}

const tendSandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<StoredSandbox | undefined> => {
  if (sandbox.state !== "ready") return undefined
  if (sandbox.power !== undefined) return undefined
  const providerMachineId = sandbox.providerMachineId
  if (providerMachineId === undefined) return undefined
  const { provider, options } = await connectWithOptions(deps, sandbox)
  const status = await provider.status(providerMachineId)
  if (status.state === "gone") {
    const lost = await lostSandbox(deps, sandbox)
    if (!lost) return undefined
    if (lost.runner && lost.workspaceId && lost.replacingDevice && lost.profileId) {
      const activity = await deps.services.store.runnerActivity(deps.userId, lost.replacingDevice)
      if (activity.live) return lost
    }
    await deps.records.put(lost)
    return undefined
  }
  if (status.state === "stopped") {
    await deps.records.put({ ...sandbox, power: "paused" })
    return undefined
  }
  const limit = pauseAfterMs(options)
  if (limit === undefined && provider.pausing?.clearAutoStop && sandbox.expiresAt) {
    await provider.pausing.clearAutoStop(providerMachineId, sandbox.expiresAt)
    const { expiresAt: _previous, ...unlimited } = sandbox
    await deps.records.put(unlimited)
    sandbox = unlimited
  }
  const reach = sandboxReach(provider, sandbox)
  const work = await followWork(deps, reach, sandbox)
  sandbox = work.sandbox
  if (work.archived) {
    await destroySandbox(deps, sandbox, "workspace")
    return undefined
  }
  const now = deps.services.runtime.clock.now()
  const activity = await (sandbox.runner && sandbox.deviceId
    ? deps.services.store.runnerActivity(deps.userId, sandbox.deviceId)
    : activityOf(reach, now))
  const lastActive = Math.max(
    activity.lastActive,
    timeOf(sandbox.lastActiveAt),
    timeOf(sandbox.workspaceOpenedAt),
    timeOf(sandbox.createdAt)
  )
  let noted =
    lastActive > timeOf(sandbox.lastActiveAt)
      ? { ...sandbox, lastActiveAt: new Date(lastActive).toISOString() }
      : sandbox
  if (status.state === "running") noted = await refreshSharedAccounts(deps, noted, reach)
  if (noted !== sandbox) await deps.records.put(noted)
  if (!sandbox.runner && activity.lastChat > (noted.checkpointAt ?? 0)) {
    try {
      noted = await checkpointSandbox(deps, noted, reach)
    } catch (cause) {
      noted = await recordBackupFailure(deps, noted, cause)
    }
  }
  if (limit !== undefined && now - lastActive >= limit) {
    await stopSandbox(deps, noted)
    return undefined
  }
  const isUnattended = limit === undefined && now - lastActive >= MOVE_WHEN_IDLE_MS
  if (isUnattended && (await canMove(deps, provider, noted))) {
    await stopSandbox(deps, { ...noted, move: { state: "listing" } }, "waking")
    return undefined
  }
  if (status.state === "running") {
    await ensureRunner(deps, noted, provider).catch((cause: unknown) =>
      deps.log(noted.id, [`Checking the runner failed: ${messageOf(cause)}`])
    )
  }
  const keepAlive = provider.pausing?.keepAlive
  const expiresAt = timeOf(noted.expiresAt)
  if (keepAlive === undefined) {
    if (expiresAt !== 0 && expiresAt - now < CYCLE_MARGIN_MS) await cycle(deps, noted)
    return undefined
  }
  const idleDeadline =
    limit === undefined ? Number.POSITIVE_INFINITY : lastActive + limit + BACKSTOP_SLACK_MS
  const extended = await extendActiveLease(provider, noted, now, idleDeadline)
  if (extended !== undefined) await deps.records.put({ ...noted, expiresAt: extended })
  return undefined
}

const canMove = async (
  deps: ManagerDeps,
  { moving }: SandboxProvider,
  sandbox: StoredSandbox
): Promise<boolean> => {
  const id = sandbox.providerMachineId
  if (id === undefined || !moving?.isNeeded(sandbox) || waitsToMove(deps, sandbox)) return false
  return moving.check(id).then(
    () => true,
    () => false
  )
}

const followWork = async (deps: ManagerDeps, reach: SandboxReach, sandbox: StoredSandbox) => {
  if (sandbox.runner) return { sandbox, archived: false }
  try {
    const followed = await followAgent(deps, reach, sandbox)
    const archived = await linkedWorkArchived(reach, followed)
    if (archived || followed.undeletedFor !== "workspace") return { sandbox: followed, archived }

    const { undeletedFor: _wanted, backupError: _backup, error: _error, ...restored } = followed
    await deps.records.put(restored)
    return { sandbox: restored, archived }
  } catch (cause) {
    await deps.log(sandbox.id, [`Checking whether it was archived failed: ${messageOf(cause)}`])
    return { sandbox, archived: false }
  }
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

const activityOf = async (reach: SandboxReach, now: number) => {
  const listed = await reach.invoke("codevisor.agents.list", {}).catch(() => undefined)
  const items = field(listed, "items")
  const agents = Array.isArray(items) ? items : []
  if (agents.some((agent: unknown) => RUNNING_TURN_STATES.has(field(agent, "state"))))
    return { lastActive: now, lastChat: 0 }
  const commands = await reach.invoke("codevisor.shell.activity", {}).catch(() => undefined)
  const running = field(commands, "running")
  if (typeof running === "number" && running > 0) return { lastActive: now, lastChat: 0 }
  const commandsAt = field(commands, "lastActiveAt")
  const lastChat = Math.max(
    0,
    ...agents.map((agent: unknown) => {
      const updatedAt = field(agent, "updatedAt")
      return timeOf(typeof updatedAt === "string" ? updatedAt : undefined)
    })
  )
  return {
    lastChat,
    lastActive: Math.max(lastChat, timeOf(typeof commandsAt === "string" ? commandsAt : undefined))
  }
}

const timeOf = (iso: string | undefined): number => {
  const time = iso === undefined ? Number.NaN : Date.parse(iso)
  return Number.isNaN(time) ? 0 : time
}
