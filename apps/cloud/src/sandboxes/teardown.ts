import type { Sandbox } from "@codevisor/api"

import { keepUntilDeletable, requireArchived, WorkspaceRestored } from "./deletion-refused.js"
import { messageOf, SandboxFailure } from "./errors.js"
import {
  CLOUD_CREATOR,
  connectFor,
  isoNow,
  SANDBOX_OWNER_TAG,
  type ManagerDeps
} from "./manager-deps.js"
import { destroyMachines } from "./move.js"
import {
  discardSnapshots,
  hasLostItsMachine,
  startForCleanup,
  snapshotsOf,
  startSandbox,
  stopSandbox
} from "./power.js"
import type { StoredSandbox } from "./records.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"
import { workIsArchived } from "./workspace-archive.js"
import { workspaceFor } from "./workspace-recovery.js"

export const SANDBOX_ARCHIVE_PATH = "/v1/sandbox-archive"

export interface ArchiveRecipient {
  readonly deviceId: string
  readonly publicKey: string
}

interface SavedSandbox {
  readonly sandbox: Sandbox
  readonly answer: unknown
}

export const finishWaitingDestroy = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if ((await recipientsFor(deps, sandbox)).length === 0) return
  const { destroyWaitsForDevice: _waiting, ...rest } = sandbox
  await destroySandbox(deps, rest)
}

export const checkRunnerArchive = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  deviceId: string,
  workspaceId: string
) => {
  if (
    !sandbox.runner ||
    sandbox.state !== "ready" ||
    sandbox.deviceId !== deviceId ||
    sandbox.workspaceId !== workspaceId.toLowerCase()
  )
    throw new SandboxFailure(403, "Only the active runner can archive its workspace")
  const activity = await deps.services.store.runnerActivity(deps.userId, deviceId)
  if (activity.live)
    throw new SandboxFailure(409, "Wait for the chat to finish before archiving its workspace")
}

export const destroySandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  reason: "explicit" | "workspace" = "explicit"
): Promise<void> => {
  if (sandbox.state === "archived") {
    await forgetArchived(deps, sandbox)
    return
  }
  if (sandbox.replacingDevice && (sandbox.runner || sandbox.restoreFrom === sandbox.id)) {
    await releaseUnplaced(deps, sandbox)
    const { deviceId: _released, ...lost } = sandbox
    await finishDestroy(deps, lost, {
      hasSavedChats: true,
      hasSavedWork: sandbox.hasSavedWork === true
    })
    return
  }
  if (sandbox.deviceId === undefined || sandbox.state === "failed") {
    await releaseUnplaced(deps, sandbox)
    await deps.records.remove(sandbox.id)
    return
  }
  if (sandbox.runner) {
    const deviceId = sandbox.deviceId
    await failingWith(deps, sandbox, "couldn't release the sandbox", async () => {
      const activity = await deps.services.store.runnerActivity(deps.userId, deviceId)
      if (activity.live)
        throw new Error("Wait for the running chat to finish before destroying its sandbox")
      await workspaceFor(deps, sandbox)
      if (sandbox.workspaceId)
        await deps.services.store.workspaces.attachChats(deps.userId, sandbox.workspaceId, deviceId)
      await deps.records.put({ ...sandbox, state: "destroying", destroyingSince: isoNow(deps) })
    })
    await deleteAsAsked(deps, sandbox, isoNow(deps), {
      hasSavedChats: !!sandbox.workspaceId,
      hasSavedWork: false
    })
    return
  }
  if (await hasLostItsMachine(deps, sandbox)) {
    await finishLost(deps, sandbox)
    return
  }
  if (sandbox.discardsChats) {
    const since = isoNow(deps)
    await deps.records.put({ ...sandbox, state: "destroying", destroyingSince: since })
    await deleteAsAsked(deps, sandbox, since, { hasSavedChats: false, hasSavedWork: false })
    return
  }
  if ((await recipientsFor(deps, sandbox)).length === 0) {
    if (reason === "workspace") {
      await stopSandbox(deps, { ...sandbox, archiveMigration: { state: "pending", retryAt: 0 } })
      return
    }
    await waitForADevice(deps, sandbox)
    return
  }
  const destroyingSince = isoNow(deps)
  const destroyingForArchive = reason === "workspace"
  await deps.records.put({ ...sandbox, state: "destroying", destroyingSince, destroyingForArchive })
  const saved = await failingWith(
    deps,
    sandbox,
    "couldn't save its chats, so nothing was destroyed",
    () => saveFirst(deps, sandbox, destroyingSince),
    "Archiving failed. The sandbox is still available."
  )
  const kept = {
    hasSavedChats: field(saved.answer, "chats") !== 0,
    hasSavedWork: field(saved.answer, "work") === true
  }
  if (destroyingForArchive) {
    try {
      await destroySaved(deps, saved.sandbox, true)
    } catch (cause) {
      if (cause instanceof WorkspaceRestored) {
        const why = `${sandbox.name}: its chats are saved, but it is no longer archived`
        await deps.records.put({ ...saved.sandbox, error: why })
        throw new SandboxFailure(409, why)
      }
      const savedAt = Date.parse(destroyingSince)
      await keepUntilDeletable(deps, saved.sandbox, { savedAt, ...kept }, cause)
      return
    }
    await finishDestroy(deps, saved.sandbox, kept)
    return
  }
  await deleteAsAsked(deps, saved.sandbox, destroyingSince, kept)
}

export const forgetDiscarded = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  await finishDestroy(deps, sandbox, { hasSavedChats: false, hasSavedWork: false })
  await forgetArchived(deps, sandbox)
}

const deleteAsAsked = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  savedAt: string,
  kept: { readonly hasSavedChats: boolean; readonly hasSavedWork: boolean }
): Promise<void> => {
  try {
    await destroySaved(deps, sandbox, false)
  } catch (cause) {
    const saved = { savedAt: Date.parse(savedAt), ...kept, asked: true as const }
    return keepUntilDeletable(deps, sandbox, saved, cause)
  }
  if (sandbox.discardsChats) await forgetDiscarded(deps, sandbox)
  else await finishDestroy(deps, sandbox, kept)
}

const failingWith = async <A>(
  deps: ManagerDeps,
  sandbox: Sandbox,
  what: string,
  work: () => Promise<A>,
  backupError?: string
): Promise<A> => {
  try {
    return await work()
  } catch (cause) {
    const reason = `${sandbox.name}: ${what}: ${messageOf(cause)}`
    await deps.log(sandbox.id, [reason])
    await deps.records.put({
      ...sandbox,
      error: reason,
      ...(backupError ? { backupError } : {})
    })
    throw new SandboxFailure(409, reason)
  }
}

const saveFirst = async (
  deps: ManagerDeps,
  sandbox: Sandbox,
  destroyingSince: string
): Promise<SavedSandbox> => {
  let running = sandbox
  if (sandbox.power !== undefined) {
    running = await startSandbox(deps, sandbox, "cleanup")
    await deps.records.put({ ...running, state: "destroying", destroyingSince })
  }
  const providerMachineId = running.providerMachineId
  if (providerMachineId === undefined) throw new Error("the provider no longer has it")
  const { provider } = await connectFor(deps, running)
  return savePackage(deps, running, sandboxReach(provider, running), false)
}

export const savePackage = async (
  deps: ManagerDeps,
  running: StoredSandbox,
  reach: SandboxReach,
  checkpoint: boolean
): Promise<SavedSandbox> => {
  const recipients = await recipientsFor(deps, running)
  if (recipients.length === 0) throw new Error("none of your devices can receive them")
  const previous = await deps.services.store.archiveInfo(deps.userId, running.id)
  const request = {
    sandboxId: running.id,
    name: running.name,
    provider: running.provider,
    ...(previous ? { requireChats: true } : {}),
    ...(checkpoint ? { checkpoint: true } : {}),
    ...(deps.services.runtime.archiveObjects ? { chunked: true } : {}),
    ...(running.workspaceId === undefined ? {} : { workspaceId: running.workspaceId }),
    ...((checkpoint && !deps.services.runtime.archiveObjects) ||
    running.remoteProjectId === undefined
      ? {}
      : { remoteProjectId: running.remoteProjectId }),
    recipients
  }
  const answer = await reach.request("POST", SANDBOX_ARCHIVE_PATH, request)
  if (checkpoint && field(answer, "chats") === 0 && field(answer, "work") === false) {
    return { sandbox: running, answer }
  }

  const stored = await deps.services.store.archiveInfo(deps.userId, running.id)
  if (stored === undefined || previous?.createdAt === stored.createdAt) {
    throw new Error("the sandbox's new package never reached Codevisor Cloud")
  }
  if (!checkpoint) await deps.log(running.id, [`Saved encrypted chats (${stored.bytes} bytes)`])
  return { sandbox: running, answer }
}

export const activeSandboxOn = async (deps: ManagerDeps, deviceId: string) => {
  const sandbox = (await deps.records.list()).find(
    (item) => item.createdOn === CLOUD_CREATOR && item.deviceId === deviceId
  )
  const isActive = sandbox?.state === "ready" && !sandbox.power && !sandbox.runner
  return isActive && sandbox.workspaceId && sandbox.providerMachineId ? sandbox : undefined
}

export const checkpointActiveSandbox = async (deps: ManagerDeps, sandbox: StoredSandbox) => {
  try {
    const { provider } = await connectFor(deps, sandbox)
    await checkpointSandbox(deps, sandbox, sandboxReach(provider, sandbox))
  } catch (cause) {
    await recordBackupFailure(deps, sandbox, cause)
    throw cause
  }
}

export const checkpointSandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  reach: SandboxReach
): Promise<StoredSandbox> => {
  if (sandbox.runner || !sandbox.workspaceId || !sandbox.deviceId) return sandbox
  const checkpointAt = deps.services.runtime.clock.now()
  const { answer } = await savePackage(deps, sandbox, reach, true)
  if (!field(answer, "chats")) return sandbox
  const { backupError: _previous, ...healthy } = sandbox
  const saved = {
    ...healthy,
    checkpointAt,
    hasSavedChats: !!field(answer, "chats"),
    hasSavedWork: field(answer, "work") === true
  }
  await deps.records.put(saved)
  return saved
}

export const recordBackupFailure = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  cause: unknown
) => {
  const backupError =
    "The latest chat backup failed. Codevisor will retry while the sandbox is available."
  const failed = { ...sandbox, backupError }
  await deps.records.put(failed)
  await deps.log(sandbox.id, [`Saving a recovery copy failed: ${messageOf(cause)}`])
  return failed
}

const destroySaved = async (
  deps: ManagerDeps,
  running: StoredSandbox,
  destroyingForArchive: boolean
): Promise<void> => {
  const providerMachineId = running.providerMachineId
  if (providerMachineId === undefined) throw new Error("the provider no longer has it")
  const { provider } = await connectFor(deps, running)
  if (destroyingForArchive) await requireArchived(deps, running)
  await destroyMachines(deps, provider, running)
}

export const finishDestroy = async (
  deps: ManagerDeps,
  running: StoredSandbox,
  {
    hasSavedChats,
    hasSavedWork
  }: { readonly hasSavedChats: boolean; readonly hasSavedWork: boolean }
): Promise<void> => {
  if (running.deviceId !== undefined) await deps.account.remove(running.deviceId)
  await deps.log(running.id, [`Destroyed ${running.name}`])
  const kept = await discardSnapshots(deps, running, snapshotsOf(running))
  const {
    providerMachineId: _gone,
    deviceId: _device,
    machineId: _machine,
    power: _power,
    pausedSnapshot: _snapshot,
    leftoverSnapshots: _leftover,
    expiresAt: _expires,
    error: _error,
    destroyingSince: _since,
    destroyingForArchive: _reason,
    checkpointAt: _saved,
    move: _move,
    backupError: _backup,
    undeletedFor: _undeleted,
    deletion: _deletion,
    madeIn: _madeIn,
    unseenDeleteAskedAt: _asked,
    replacingDevice,
    restoreFrom: _origin,
    ...rest
  } = running
  const source = replacingDevice ?? running.deviceId
  if (running.workspaceId === undefined || (!hasSavedChats && !hasSavedWork)) {
    await deps.services.store.removeArchive(deps.userId, running.id)
  }
  await deps.records.put({
    ...rest,
    ...(running.runner && running.workspaceId ? { cloudRecovery: true } : {}),
    ...(source ? { previousDeviceIds: [...(running.previousDeviceIds ?? []), source] } : {}),
    state: "archived",
    archiveMigration: { state: "complete" },
    archivedAt: isoNow(deps),
    hasSavedChats,
    hasSavedWork,
    ...(kept.length === 0 ? {} : { leftoverSnapshots: kept })
  })
}

export const recoverForCleanup = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<Sandbox | undefined> => {
  const recovered = await startForCleanup(deps, sandbox)
  if (recovered !== undefined) return recovered

  await finishLost(deps, sandbox)
  return undefined
}

export const finishLost = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  if (sandbox.discardsChats) return forgetDiscarded(deps, sandbox)
  const kept = (await deps.services.store.archive(deps.userId, sandbox.id)) !== undefined
  await finishDestroy(deps, sandbox, { hasSavedChats: kept, hasSavedWork: kept })
}

export const resumeDestroy = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  const recovered = await recoverForCleanup(deps, sandbox)
  if (recovered === undefined) return

  const { destroyingSince: _since, destroyingForArchive, ...rest } = recovered
  const ready: Sandbox = { ...rest, state: "ready" }
  if (destroyingForArchive && !(await workIsArchived(deps, ready))) {
    await deps.records.put({ ...ready, archiveMigration: { state: "complete" } })
    return
  }
  await destroySandbox(deps, ready, destroyingForArchive ? "workspace" : "explicit")
}

export const recipientsFor = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<ReadonlyArray<ArchiveRecipient>> => {
  const machines = (await deps.account.presences())
    .filter(
      (presence) => presence.ephemeral === undefined && presence.deviceId !== sandbox.deviceId
    )
    .map((presence) => ({ deviceId: presence.deviceId, publicKey: presence.publicKey }))
  const known = new Set(machines.map((machine) => machine.deviceId))
  const devices = (await deps.services.store.devices(deps.userId))
    .filter((device) => !known.has(device.deviceId) && device.deviceId !== sandbox.deviceId)
    .map((device) => ({ deviceId: device.deviceId, publicKey: device.publicKey }))
  return [...machines, ...devices]
}

const waitForADevice = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  let stopped = sandbox
  if (sandbox.power === undefined) stopped = await stopSandbox(deps, sandbox)
  const { error: _error, ...rest } = stopped
  await deps.records.put({ ...rest, destroyWaitsForDevice: true })
  await deps.log(sandbox.id, [
    `${sandbox.name} is paused and will be destroyed once one of your devices can keep its chats`
  ])
}

const forgetArchived = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  await deps.services.store.parts.forget(deps.userId, sandbox.id)
  if ((await deps.services.store.archive(deps.userId, sandbox.id)) !== undefined) {
    throw new SandboxFailure(
      409,
      `${sandbox.name}'s chats haven't reached one of your machines yet, so it's kept until they do`
    )
  }
  await deps.records.remove(sandbox.id)
}

export const releaseUnplaced = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  if (sandbox.providerMachineId !== undefined) {
    const { provider } = await connectFor(deps, sandbox)
    await destroyMachines(deps, provider, sandbox)
  } else if (sandbox.provisionId !== undefined) {
    const { provider } = await connectFor(deps, sandbox)
    for (const machine of await provider.list(SANDBOX_OWNER_TAG)) {
      if (
        machine.tags.owner === SANDBOX_OWNER_TAG &&
        machine.tags.machine === sandbox.provisionId
      ) {
        await provider.destroy(machine.providerMachineId)
      }
    }
  }
  let deviceId = sandbox.deviceId
  if (!deviceId && sandbox.provisionId && sandbox.providerMachineId) {
    const redeemed = await deps.account.redeemedDevices([sandbox.id], Date.parse(sandbox.createdAt))
    deviceId = redeemed.get(sandbox.id)
  }
  if (deviceId !== undefined) {
    if (sandbox.restoreFrom !== undefined) {
      await deps.services.store.releaseArchive(deps.userId, sandbox.restoreFrom, deviceId)
    }
    await deps.account.remove(deviceId)
  }
}

export const cleanFailedProvision = async (
  deps: ManagerDeps,
  failed: StoredSandbox
): Promise<void> => {
  if (failed.state !== "failed" || !failed.provisionId) return
  try {
    await releaseUnplaced(deps, failed)
    if (failed.cancelled) {
      if (failed.replacingDevice && (failed.runner || failed.restoreFrom === failed.id)) {
        const { deviceId: _released, provisionId: _attempt, cancelled: _cancel, ...lost } = failed
        await finishDestroy(deps, lost, {
          hasSavedChats: true,
          hasSavedWork: failed.hasSavedWork === true
        })
      } else await deps.records.remove(failed.id)
      return
    }
    const {
      provisionId: _attempt,
      providerMachineId: _provider,
      deviceId: _device,
      machineId: _machine,
      ...record
    } = failed
    await deps.records.put(record)
  } catch (cause) {
    await deps.log(failed.id, [
      `Could not release the failed sandbox. Codevisor will retry. ${messageOf(cause)}`
    ])
  }
}
