import type { Sandbox } from "@codevisor/api"

import type { ManagerDeps } from "./manager-deps.js"
import { stopSandbox } from "./power.js"
import { destroySandbox, recipientsFor, recoverForCleanup } from "./teardown.js"
import { workspaceIsArchived } from "./workspace-archive.js"

export interface ArchiveCandidate {
  readonly deviceId: string
  readonly workspaceId: string
}

const retryDelayMs = 60 * 60 * 1000

export const queueArchiveCheck = async (
  deps: ManagerDeps,
  sandbox: Sandbox,
  candidate: ArchiveCandidate
): Promise<void> => {
  if (sandbox.state !== "ready" || sandbox.power !== "paused") return
  if (sandbox.archiveMigration !== undefined || sandbox.destroyWaitsForDevice === true) return
  if (sandbox.deviceId !== candidate.deviceId) return
  if (sandbox.workspaceId?.toLowerCase() !== candidate.workspaceId.toLowerCase()) return
  await deps.records.put({ ...sandbox, archiveMigration: { state: "pending", retryAt: 0 } })
}

export const migratePausedArchive = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if (sandbox.state !== "ready" || sandbox.destroyWaitsForDevice === true) return
  const now = deps.services.runtime.clock.now()
  const migration = sandbox.archiveMigration
  if (migration?.state !== "pending" || migration.retryAt > now) return
  if ((await recipientsFor(deps, sandbox)).length === 0) return

  const attempt: Sandbox = {
    ...sandbox,
    archiveMigration: { state: "pending", retryAt: now + retryDelayMs }
  }
  await deps.records.put(attempt)
  const awake = await recoverForCleanup(deps, attempt)
  if (awake === undefined) return
  try {
    if (await workspaceIsArchived(deps, awake)) {
      await destroySandbox(deps, awake, "workspace")
      return
    }
    await stopSandbox(deps, { ...awake, archiveMigration: { state: "complete" } })
  } catch (cause) {
    const latest = await deps.records.existing(sandbox.id)
    if (latest.state === "ready" && latest.power === undefined) await stopSandbox(deps, latest)
    throw cause
  }
}
