import {
  keepUntilDeletable,
  requireArchived,
  withoutDeletion,
  WorkspaceRestored,
  type SavedChats
} from "./deletion-refused.js"
import { messageOf } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { destroyMachines } from "./move.js"
import { MachineOutOfSight } from "./provider-project.js"
import { SandboxChanged, type StoredSandbox } from "./records.js"
import { activityOf } from "./sandbox-activity.js"
import { sandboxReach } from "./sandbox-reach.js"
import { destroySandbox, finishDestroy, finishLost } from "./teardown.js"

type Attempt =
  | { readonly outcome: "waiting" | "deleted" }
  | { readonly outcome: "wanted"; readonly sandbox: StoredSandbox }

const waiting: Attempt = { outcome: "waiting" }

export const retryDeletion = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  when: "due" | "now" = "due"
): Promise<Attempt> => {
  const { deletion, providerMachineId, power } = sandbox
  if (deletion === undefined || providerMachineId === undefined)
    return { outcome: "wanted", sandbox }
  if (power === "waking") return waiting

  const now = deps.services.runtime.clock.now()
  const { provider } = await connectFor(deps, sandbox)
  const { state } = await provider.status(providerMachineId)
  const gone = state === "gone" && sandbox.pausedSnapshot === undefined
  if (deletion.state === "woken") {
    if (gone) return wantedAgain(deps, sandbox)
    if (power === "paused" || state === "stopped") return checkAwake(deps, sandbox)
    if ((await standing(deps, sandbox)) === "restored") return wantedAgain(deps, sandbox)
    if (now >= deletion.until) await deps.records.put(withoutDeletion(sandbox))
    return waiting
  }

  const { retryAt, state: _refused, ...saved } = deletion
  if (gone) return deleted(deps, sandbox, saved)
  if (power === undefined && state === "stopped") return checkAwake(deps, sandbox)
  if (state === "running" || state === "starting") {
    const chat = await standing(deps, sandbox, saved.savedAt)
    if (chat === "restored") return wantedAgain(deps, sandbox)
    if (chat === "unknown") return waiting
  }
  if (when === "due" && now < retryAt) return waiting

  await requireUnchanged(deps, sandbox)
  try {
    await destroyMachines(deps, provider, sandbox)
  } catch (cause) {
    await keepUntilDeletable(deps, sandbox, saved, cause)
    return waiting
  }
  return deleted(deps, sandbox, saved)
}

export const removeSandbox = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  try {
    if (sandbox.deletion?.state !== "refused") return await destroySandbox(deps, sandbox)
    const attempt = await retryDeletion(deps, sandbox, "now")
    if (attempt.outcome === "wanted") await destroySandbox(deps, attempt.sandbox)
  } catch (cause) {
    if (!(cause instanceof MachineOutOfSight) || cause.isInAnotherProject) throw cause
    await deps.log(sandbox.id, [
      `Removed from the list although nobody can say whether it is gone: ${cause.message}`
    ])
    await finishLost(deps, withoutDeletion(sandbox))
  }
}

export const retryDeletionsOn = async (
  deps: ManagerDeps,
  accountId: string,
  exclusively: (id: string, work: () => Promise<unknown>) => Promise<void>
): Promise<void> => {
  for (const sandbox of await deps.records.list()) {
    if (sandbox.accountId !== accountId || sandbox.deletion?.state !== "refused") continue
    const due: StoredSandbox = { ...sandbox, deletion: { ...sandbox.deletion, retryAt: 0 } }
    await deps.records.put(due)
    await exclusively(sandbox.id, () => retryDeletion(deps, due)).catch((cause: unknown) =>
      deps.log(sandbox.id, [`Deleting it with the new key waits: ${messageOf(cause)}`])
    )
  }
}

const deleted = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  { hasSavedChats, hasSavedWork }: SavedChats
): Promise<Attempt> => {
  await finishDestroy(deps, withoutDeletion(sandbox), { hasSavedChats, hasSavedWork })
  return { outcome: "deleted" }
}

const wantedAgain = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<Attempt> => {
  const wanted = withoutDeletion(sandbox)
  await deps.records.put(wanted)
  return { outcome: "wanted", sandbox: wanted }
}

const checkAwake = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<Attempt> => {
  await deps.records.put({
    ...withoutDeletion(sandbox),
    power: "paused",
    archiveMigration: { state: "pending", retryAt: 0 }
  })
  return waiting
}

const standing = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  savedAt = Number.POSITIVE_INFINITY
): Promise<"archived" | "restored" | "unknown"> => {
  try {
    await requireArchived(deps, sandbox)
    const { provider } = await connectFor(deps, sandbox)
    const now = deps.services.runtime.clock.now()
    const { lastChat, isSettled } = await activityOf(sandboxReach(provider, sandbox), now)
    if (!isSettled) return "unknown"
    return lastChat > savedAt ? "restored" : "archived"
  } catch (cause) {
    return cause instanceof WorkspaceRestored ? "restored" : "unknown"
  }
}

const requireUnchanged = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  const latest = await deps.records.existing(sandbox.id)
  if (latest.power !== sandbox.power || latest.deletion?.state !== "refused")
    throw new SandboxChanged()
}
