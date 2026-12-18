import type { Sandbox, Project } from "@codevisor/api"
import type { SandboxRemote } from "@codevisor/sandboxes"

import { cloneFailure, NO_GIT_ACCESS, type SandboxGitAccess } from "./sandbox-git.js"
import { askSandbox } from "./sandbox-remote-calls.js"
import { bringBackChats } from "./sandbox-saved-chats.js"
import { bringBackWork, startsOnNewBranch } from "./sandbox-saved-work.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import type { SandboxDeps } from "./sandboxes.js"

export const SANDBOX_WORKSPACE_LABEL = "codevisor-sandbox"

export interface PlacedWorkspace {
  readonly remoteProjectId: string
  readonly workspaceId?: string
  readonly workspaceOpenedAt?: string
}

export type RemoteWorkspaceState = "active" | "archived" | "missing"

export type RemoteWorkspace =
  | { readonly state: "missing" }
  | { readonly state: "active" | "archived"; readonly id: string; readonly name?: string }

export interface WorkspaceSetup {
  readonly remote: SandboxRemote
  readonly setup: SandboxSetupProgress
  readonly git?: SandboxGitAccess
}

export const placeWorkspace = async (
  deps: SandboxDeps,
  machine: Sandbox & { readonly machineId: string },
  { remote, setup, git = NO_GIT_ACCESS }: WorkspaceSetup
): Promise<PlacedWorkspace> => {
  const project = (await deps.projects.get(machine.projectId)) ?? requestedProject(machine)

  const remoteProjectId = await remoteProjectFor(deps, machine, project, git)
  if (project.repoUrl !== undefined) {
    await bringBackWork(deps, machine, { remote, setup, remoteProjectId })
  }
  if (machine.restoresWorkspace === true && machine.workspaceId !== undefined) {
    const restored = await restoreWorkspace(deps, machine, remoteProjectId, machine.workspaceId)
    await bringBackChats(deps, machine, setup)
    return restored
  }
  if (machine.workspaceId !== undefined)
    return { remoteProjectId, workspaceId: machine.workspaceId }
  if (machine.defersWorkspace === true) return { remoteProjectId }

  const workspaceId = deps.newId()
  await upsertWorkspace(deps, machine.machineId, {
    workspaceId,
    projectId: remoteProjectId,
    name: machine.name,
    hasCustomName: false,
    labels: { [SANDBOX_WORKSPACE_LABEL]: machine.id }
  })
  return { remoteProjectId, workspaceId, workspaceOpenedAt: isoNow(deps) }
}

export const remoteWorkspace = async (
  deps: SandboxDeps,
  machine: Sandbox & { readonly machineId: string }
): Promise<RemoteWorkspace> => {
  const listed = await deps.remoteTools.call(machine.machineId, "codevisor.workspaces.list", {})
  const workspace = workspacesIn(listed).find((candidate) =>
    sameId(candidate.id, machine.workspaceId)
  )
  if (workspace === undefined) return { state: "missing" }

  const state = workspace.isArchived ? "archived" : "active"
  const found = { id: workspace.id.toLowerCase(), state } as const
  return workspace.name === undefined ? found : { ...found, name: workspace.name }
}

const restoreWorkspace = async (
  deps: SandboxDeps,
  machine: Sandbox & { readonly machineId: string },
  remoteProjectId: string,
  workspaceId: string
): Promise<PlacedWorkspace> => {
  await deps.localWorkspaces.remove(workspaceId)
  await upsertWorkspace(deps, machine.machineId, {
    workspaceId,
    projectId: remoteProjectId,
    name: machine.workspaceName ?? machine.name,
    hasCustomName: false,
    labels: { [SANDBOX_WORKSPACE_LABEL]: machine.id }
  })
  return { remoteProjectId, workspaceId, workspaceOpenedAt: isoNow(deps) }
}

const upsertWorkspace = (deps: SandboxDeps, machineId: string, args: unknown): Promise<unknown> =>
  askSandbox(deps, { machineId, tool: "codevisor.workspaces.upsert", args, repeatable: true })

export const isoNow = (deps: SandboxDeps): string => new Date(deps.clock.now()).toISOString()

type ProjectSource = Pick<Project, "name" | "repoUrl" | "worktreeBase" | "defaultRunLocation">

const requestedProject = (machine: Sandbox): ProjectSource => {
  if (machine.projectName === undefined) {
    throw new Error(`No project ${machine.projectId} on this machine`)
  }
  return {
    name: machine.projectName,
    ...(machine.repoUrl === undefined ? {} : { repoUrl: machine.repoUrl })
  }
}

const remoteProjectFor = async (
  deps: SandboxDeps,
  machine: Sandbox & { readonly machineId: string },
  project: ProjectSource,
  git: SandboxGitAccess
): Promise<string> => {
  const { machineId } = machine
  const { repoUrl } = project
  if (repoUrl === undefined) {
    return idOf(
      await askSandbox(deps, { machineId, tool: "codevisor.projects.create_scratch", args: {} })
    )
  }

  const clone = cloneArguments(machine, project, repoUrl)
  const cloned = await askSandbox(deps, {
    machineId,
    tool: "codevisor.projects.clone",
    args: clone,
    repeatable: true
  }).catch((cause: unknown) => {
    throw cloneFailure(cause, repoUrl, git, deps.machineName())
  })
  return idOf(cloned)
}

const cloneArguments = (machine: Sandbox, project: ProjectSource, repoUrl: string) => ({
  url: repoUrl,
  name: project.name,
  startsOnNewBranch: startsOnNewBranch(machine),
  ...(project.worktreeBase === undefined ? {} : { worktreeBase: project.worktreeBase }),
  ...(project.defaultRunLocation === undefined
    ? {}
    : { defaultRunLocation: project.defaultRunLocation })
})

interface ListedWorkspace {
  readonly id: string
  readonly isArchived: boolean
  readonly name?: string
}

const workspacesIn = (listed: unknown): ReadonlyArray<ListedWorkspace> => {
  const items = Array.isArray(listed) ? listed : recordField(listed, "items")
  if (!Array.isArray(items)) throw new Error("The sandbox didn't list its workspaces")
  return items.flatMap(listedWorkspace)
}

const listedWorkspace = (item: unknown): ReadonlyArray<ListedWorkspace> => {
  const id = idIn(item, "workspaceId")
  if (id === undefined) return []
  const name = recordField(item, "name")
  const isArchived = recordField(item, "isArchived") === true
  return [typeof name === "string" ? { id, isArchived, name } : { id, isArchived }]
}

const idOf = (project: unknown): string => {
  const id = idIn(project, "projectId")
  if (id === undefined) throw new Error("The sandbox didn't return a project id")
  return id
}

const idIn = (value: unknown, namedKey: string): string | undefined => {
  const id = recordField(value, namedKey) ?? recordField(value, "id")
  return typeof id === "string" ? id : undefined
}

const sameId = (left: string, right: string | undefined): boolean =>
  left.toLowerCase() === right?.toLowerCase()

const recordField = (value: unknown, key: string): unknown =>
  isRecord(value) ? value[key] : undefined

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null
