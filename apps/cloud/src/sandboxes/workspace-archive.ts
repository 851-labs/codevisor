import type { Sandbox } from "@codevisor/api"

import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"

export const workspaceIsArchived = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<boolean> => {
  if (sandbox.providerMachineId === undefined) return false
  const { provider } = await connectFor(deps, sandbox)
  return linkedWorkspaceArchived(sandboxReach(provider, sandbox.providerMachineId), sandbox)
}

export const linkedWorkspaceArchived = async (
  reach: SandboxReach,
  sandbox: Sandbox
): Promise<boolean> => {
  const id = sandbox.workspaceId?.toLowerCase()
  if (!id || !sandbox.deviceId) return false
  const workspaces = await reach.request("GET", "/v1/workspaces")
  if (!Array.isArray(workspaces)) throw new Error("The sandbox didn't list its workspaces")
  return workspaces.some((workspace: unknown) => {
    const candidate = field(workspace, "id")
    return (
      typeof candidate === "string" &&
      candidate.toLowerCase() === id &&
      field(workspace, "isArchived") === true
    )
  })
}
