import type { Sandbox } from "@codevisor/api"
import { pauseAfterMs, type SandboxProvider } from "@codevisor/sandboxes/core"

import { refreshSharedAccounts } from "./account-sync.js"
import { followAgent } from "./agent-workspace.js"
import { withoutDeletion } from "./deletion-refused.js"
import { messageOf } from "./errors.js"
import { connectWithOptions, type ManagerDeps } from "./manager-deps.js"
import { waitsToMove } from "./move.js"
import { startSandbox, stopSandbox } from "./power.js"
import { isStanding, SandboxChanged, type StoredSandbox } from "./records.js"
import { retryDeletion } from "./retry-deletion.js"
import { ensureRunner } from "./runner-recovery.js"
import { activityOf, runnerActivityOf, timeOf } from "./sandbox-activity.js"
import { sandboxReach, type SandboxReach } from "./sandbox-reach.js"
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
  listed: StoredSandbox
): Promise<StoredSandbox | undefined> => {
  if (listed.state !== "ready") return undefined
  if (await queuedOldArchive(deps, listed)) return undefined
  const attempt = await retryDeletion(deps, listed)
  if (attempt.outcome !== "wanted") return undefined
  let { sandbox } = attempt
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
  const since = Math.max(
    timeOf(sandbox.lastActiveAt),
    timeOf(sandbox.workspaceOpenedAt),
    timeOf(sandbox.createdAt)
  )
  const isDue = (lastActive: number) => limit !== undefined && now - lastActive >= limit
  const activity = await (sandbox.runner && sandbox.deviceId
    ? runnerActivityOf(reach, deps.services.store.runnerActivity(deps.userId, sandbox.deviceId), {
        now,
        isDue: (lastChat) => isDue(Math.max(since, lastChat))
      })
    : activityOf(reach, now))
  const lastActive = Math.max(activity.lastActive, since)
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
  if (isDue(lastActive)) {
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

const queuedOldArchive = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<boolean> => {
  if (sandbox.undeletedFor !== "workspace" || sandbox.power !== "paused") return false
  await deps.records.put({
    ...withoutDeletion(sandbox),
    archiveMigration: { state: "pending", retryAt: 0 }
  })
  return true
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
    if (followed.undeletedFor === undefined) return { sandbox: followed, archived }

    const current = withoutDeletion(followed)
    await deps.records.put(current)
    return { sandbox: current, archived }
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
