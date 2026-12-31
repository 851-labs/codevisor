import type { Sandbox } from "@codevisor/api"

import { agentIsArchived } from "./agent-workspace.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"

export const workIsArchived = async (deps: ManagerDeps, sandbox: Sandbox): Promise<boolean> => {
  if (sandbox.providerMachineId === undefined) return false
  const { provider } = await connectFor(deps, sandbox)
  return linkedWorkArchived(sandboxReach(provider, sandbox), sandbox)
}

export const linkedWorkArchived = async (
  reach: SandboxReach,
  { deviceId, workspaceId, agentId }: Sandbox
): Promise<boolean> => {
  if (!deviceId) return false
  if (workspaceId) return workspaceIsArchived(reach, workspaceId.toLowerCase())
  if (agentId) return agentIsArchived(reach, agentId)
  return false
}

const workspaceIsArchived = async (reach: SandboxReach, id: string): Promise<boolean> => {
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
