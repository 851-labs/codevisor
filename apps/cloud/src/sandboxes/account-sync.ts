import { pushSharedAccounts } from "./environment-push.js"
import { messageOf } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { sandboxReach, type SandboxReach } from "./sandbox-reach.js"

export const acceptsSharedAccounts = (sandbox: StoredSandbox) =>
  sandbox.state === "ready" &&
  !sandbox.runner &&
  !sandbox.power &&
  !sandbox.cancelled &&
  !sandbox.destroyWaitsForDevice &&
  !!sandbox.providerMachineId &&
  !!sandbox.deviceId &&
  sandbox.deviceId !== sandbox.replacingDevice

export const refreshSharedAccounts = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  reach: SandboxReach
): Promise<StoredSandbox> => {
  if (!acceptsSharedAccounts(sandbox)) return sandbox
  try {
    const previous = sandbox.sharedAccountsVersion
    const version = await pushSharedAccounts(reach, deps.environment, previous)
    if (version !== previous) return { ...sandbox, sharedAccountsVersion: version }
  } catch (cause) {
    await deps.log(sandbox.id, [`Syncing harness accounts failed: ${messageOf(cause)}`])
  }
  return sandbox
}

export const syncRunningSandbox = async (deps: ManagerDeps, id: string) => {
  const sandbox = await deps.records.existing(id)
  if (!acceptsSharedAccounts(sandbox)) return
  const { provider } = await connectFor(deps, sandbox)
  const updated = await refreshSharedAccounts(deps, sandbox, sandboxReach(provider, sandbox))
  if (updated !== sandbox) await deps.records.put(updated)
}
