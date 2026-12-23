import type { CreateSandboxRequest } from "@codevisor/api"

import { SandboxFailure } from "./errors.js"
import type { ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

export const workspaceFor = async (deps: ManagerDeps, sandbox: StoredSandbox) => {
  if (!sandbox.runner || !sandbox.workspaceId) return undefined
  const { store } = deps.services
  const existing = await store.workspaces.get(deps.userId, sandbox.workspaceId, sandbox.id)
  if (existing) return existing
  const key = await store.secret(deps.userId, "runner-key", sandbox.id)
  if (typeof key !== "string") throw new SandboxFailure(409, "Missing workspace chat key")
  return store.workspaces.attach(deps.userId, sandbox, key)
}

export const archivedOrigin = async (
  deps: ManagerDeps,
  request: CreateSandboxRequest,
  archived: StoredSandbox
): Promise<CreateSandboxRequest> => {
  if (archived.state !== "archived" || archived.workspaceId === undefined)
    throw new SandboxFailure(409, `${archived.name} isn't archived with a workspace to restore`)
  if (
    !(archived.runner && archived.cloudRecovery) &&
    !(await deps.services.store.archiveInfo(deps.userId, archived.id))
  )
    throw new SandboxFailure(
      409,
      `${archived.name}'s chats and work are on one of your Macs; restore it from there`
    )
  if (archived.runner && request.agent)
    throw new SandboxFailure(409, "Restore the workspace before starting another agent")
  if (archived.runner) await workspaceFor(deps, archived)
  const { repoUrl: _repo, projectName: _project, harnessId: _harness, ...placement } = request
  return {
    ...placement,
    projectId: archived.projectId,
    name: archived.name,
    workspaceId: archived.workspaceId,
    restoresWorkspace: true,
    ...(archived.projectName === undefined ? {} : { projectName: archived.projectName }),
    ...(archived.repoUrl === undefined ? {} : { repoUrl: archived.repoUrl }),
    ...(archived.harnessId === undefined ? {} : { harnessId: archived.harnessId }),
    ...(archived.hasSavedWork === true ? { hasSavedWork: true } : {}),
    ...(archived.hasSavedChats === true ? { hasSavedChats: true } : {})
  }
}
