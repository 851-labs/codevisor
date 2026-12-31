import { isoNow, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { field, type SandboxReach } from "./sandbox-reach.js"
import { SANDBOX_WORKSPACE_LABEL } from "./workspace.js"

export const followAgent = async (
  deps: ManagerDeps,
  reach: SandboxReach,
  sandbox: StoredSandbox
): Promise<StoredSandbox> => {
  if (sandbox.agentId === undefined) return sandbox
  if (sandbox.defersWorkspace !== true) return dropSpareWorkspace(deps, reach, sandbox)
  if (sandbox.workspaceId !== undefined) return sandbox

  const workspaceId = textIn(await agentOn(reach, sandbox.agentId), "workspaceId")
  if (workspaceId === undefined) return sandbox
  return save(deps, {
    ...sandbox,
    workspaceId: workspaceId.toLowerCase(),
    workspaceOpenedAt: isoNow(deps)
  })
}

export const agentIsArchived = async (reach: SandboxReach, agentId: string): Promise<boolean> =>
  field(await agentOn(reach, agentId), "archived") === true

const dropSpareWorkspace = async (
  deps: ManagerDeps,
  reach: SandboxReach,
  sandbox: StoredSandbox
): Promise<StoredSandbox> => {
  const spare = await spareWorkspace(reach, sandbox.id)
  if (spare === undefined) return save(deps, { ...sandbox, defersWorkspace: true })

  await reach.request("DELETE", `/v1/workspaces/${encodeURIComponent(spare)}`)
  const { workspaceId, ...rest } = sandbox
  const linked = workspaceId === undefined || sameId(workspaceId, spare) ? {} : { workspaceId }
  return save(deps, { ...rest, ...linked, defersWorkspace: true })
}

const spareWorkspace = async (
  reach: SandboxReach,
  sandboxId: string
): Promise<string | undefined> => {
  const snapshot = await reach.request("GET", "/v1/workspace-snapshot")
  const placed = listIn(snapshot, "workspaces").find(
    (workspace) => field(field(workspace, "labels"), SANDBOX_WORKSPACE_LABEL) === sandboxId
  )
  const id = textIn(placed, "id")
  if (id === undefined) return undefined

  const isInside = (item: unknown) => sameId(textIn(item, "workspaceId"), id)
  const holdsTab = listIn(snapshot, "panes").some(
    (pane) => isInside(pane) && field(pane, "resourceKind") !== undefined
  )
  if (holdsTab || (await agentsOn(reach)).some(isInside)) return undefined
  return id
}

const agentOn = async (reach: SandboxReach, agentId: string): Promise<unknown> =>
  (await agentsOn(reach)).find((agent) => sameId(textIn(agent, "agentId"), agentId))

const agentsOn = async (reach: SandboxReach): Promise<ReadonlyArray<unknown>> =>
  listIn(await reach.request("GET", "/v1/agents"), "items")

const save = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<StoredSandbox> => {
  await deps.records.put(sandbox)
  return sandbox
}

const listIn = (answer: unknown, key: string): ReadonlyArray<unknown> => {
  const list = field(answer, key)
  if (!Array.isArray(list)) throw new Error(`The sandbox didn't list its ${key}`)
  return list
}

const textIn = (value: unknown, key: string): string | undefined => {
  const text = field(value, key)
  return typeof text === "string" ? text : undefined
}

const sameId = (left: string | undefined, right: string): boolean =>
  left?.toLowerCase() === right.toLowerCase()
