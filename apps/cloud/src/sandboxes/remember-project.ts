import { SandboxFailure } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { SandboxChanged, type StoredSandbox } from "./records.js"

export const rememberProject = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<StoredSandbox> => {
  const { accountId, providerMachineId, madeIn } = sandbox
  if (madeIn !== undefined || accountId === undefined || providerMachineId === undefined)
    return sandbox
  const project = await deps.catalog.projectOf(accountId)
  if (project === undefined) return sandbox

  try {
    const { provider } = await connectFor(deps, sandbox)
    await provider.status(providerMachineId)
    const known = { ...sandbox, madeIn: project.id }
    await deps.records.since(sandbox).put(known)
    return known
  } catch (cause) {
    if (cause instanceof SandboxFailure || cause instanceof SandboxChanged) return sandbox
    await deps.log(sandbox.id, [`Looking for its project failed: ${String(cause)}`])
    return sandbox
  }
}
