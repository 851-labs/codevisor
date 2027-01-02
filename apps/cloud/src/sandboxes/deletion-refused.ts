import { messageOf } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { stopSandbox } from "./power.js"
import type { PendingDeletion, StoredSandbox } from "./records.js"
import { sandboxReach } from "./sandbox-reach.js"
import { linkedWorkArchived } from "./workspace-archive.js"

const DELETE_RETRY_MS = 60 * 60 * 1000

export type SavedChats = Pick<
  Extract<PendingDeletion, { state: "refused" }>,
  "savedAt" | "hasSavedChats" | "hasSavedWork" | "asked"
>

export class WorkspaceRestored extends Error {}

export const requireArchived = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  const { provider } = await connectFor(deps, sandbox)
  if (!(await linkedWorkArchived(sandboxReach(provider, sandbox), sandbox)))
    throw new WorkspaceRestored("It is no longer archived")
}

export const withoutDeletion = (sandbox: StoredSandbox): StoredSandbox => {
  const { deletion: _deletion, undeletedFor: _old, backupError, error, ...rest } = sandbox
  if (sandbox.deletion !== undefined || sandbox.undeletedFor === "workspace") return rest
  return {
    ...rest,
    ...(backupError === undefined ? {} : { backupError }),
    ...(error === undefined ? {} : { error })
  }
}

export const keepUntilDeletable = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  saved: SavedChats,
  cause: unknown
): Promise<void> => {
  const reason = messageOf(cause)
  const failure = `${sandbox.name}: ${sandbox.discardsChats ? "" : "its chats are saved, but "}destroying it failed: ${reason}`
  await deps.log(sandbox.id, [failure])
  const kept: StoredSandbox = {
    ...withoutDeletion(sandbox),
    archiveMigration: { state: "complete" },
    ...(saved.asked && { error: failure }),
    deletion: {
      state: "refused",
      retryAt: deps.services.runtime.clock.now() + DELETE_RETRY_MS,
      ...saved
    }
  }
  const paused = {
    ...kept,
    backupError: `${saved.asked ? "Paused" : "Archived and paused"}, so only its disk can cost money. It couldn’t be deleted yet, and Codevisor tries again every hour. ${reason}`
  }
  if (kept.power !== undefined) return deps.records.put(paused)

  await deps.records.put({
    ...kept,
    backupError: `${saved.asked ? "It" : "Archived, but it"} still runs and can cost money. It couldn’t be deleted yet, and Codevisor tries again every hour. ${reason}`
  })
  const { provider } = await connectFor(deps, kept)
  if (provider.pausing === undefined || provider.pausing.refusal !== undefined) return

  try {
    const check = saved.asked ? undefined : () => requireArchived(deps, kept)
    await stopSandbox(deps, paused, "paused", check)
  } catch (stuck) {
    if (stuck instanceof WorkspaceRestored) return deps.records.put(withoutDeletion(kept))
    await deps.log(sandbox.id, [`Pausing ${sandbox.name} failed: ${messageOf(stuck)}`])
  }
}
