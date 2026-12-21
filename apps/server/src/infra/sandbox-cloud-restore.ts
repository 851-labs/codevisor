import { FLEET_SANDBOX_CHATS_PATH, Sandbox, WaitForSandboxResponse } from "@codevisor/api"
import { SAVED_CHAT_FORMAT } from "@codevisor/db"
import { Schema } from "effect"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { askSandbox } from "./sandbox-remote-calls.js"
import { bringBackChats, type SavedChatsDeps } from "./sandbox-saved-chats.js"
import type { SavedWorkStore } from "./sandbox-saved-work.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import { SANDBOX_WORKSPACE_LABEL } from "./sandbox-workspace.js"
import type { SandboxDeps } from "./sandboxes.js"

export interface CloudRestoreDeps extends SavedChatsDeps {
  readonly cloud: Pick<CloudSandboxClient, "request">
  readonly savedWork: Pick<SavedWorkStore, "get" | "remove">
  readonly localWorkspaces: SandboxDeps["localWorkspaces"]
}

const decodeSandbox = Schema.decodeUnknownSync(Sandbox)
const decodeWait = Schema.decodeUnknownSync(WaitForSandboxResponse)
const WAIT_ROUNDS = 40
const WAIT_MS = 50_000

type Ready = Sandbox & { readonly machineId: string; readonly remoteProjectId: string }

export const restoreFromCloud = async (
  deps: CloudRestoreDeps,
  workspaceId: string,
  archivedId: string,
  workspaceName?: string
): Promise<void> => {
  const record = decodeSandbox(await deps.cloud.request("GET", `/api/sandboxes/${archivedId}`))
  const archived = workspaceName === undefined ? record : { ...record, workspaceName }
  if (archived.state !== "archived" || archived.profileId === undefined) return
  const work = await deps.savedWork.get(workspaceId)
  const created = decodeSandbox(
    await deps.cloud.request("POST", "/api/sandboxes", {
      profileId: archived.profileId,
      projectId: archived.projectId,
      name: archived.name,
      workspaceId,
      ...(archived.projectName === undefined ? {} : { projectName: archived.projectName }),
      ...(archived.repoUrl === undefined ? {} : { repoUrl: archived.repoUrl }),
      ...(archived.harnessId === undefined ? {} : { harnessId: archived.harnessId }),
      restoresWorkspace: true,
      ...(work === undefined ? {} : { hasSavedWork: true }),
      ...(archived.hasSavedChats === true ? { hasSavedChats: true } : {})
    })
  )
  try {
    const ready = await untilReady(deps, created.id)
    if (work !== undefined) {
      await askSandbox(deps, {
        machineId: ready.machineId,
        tool: FLEET_SANDBOX_CHATS_PATH,
        args: {
          action: "restore_work",
          format: SAVED_CHAT_FORMAT,
          projectId: ready.remoteProjectId,
          work
        }
      })
    }
    await deps.localWorkspaces.remove(workspaceId)
    await askSandbox(deps, {
      machineId: ready.machineId,
      tool: "codevisor.workspaces.upsert",
      args: {
        workspaceId,
        projectId: ready.remoteProjectId,
        name: archived.workspaceName ?? archived.name,
        hasCustomName: false,
        labels: { [SANDBOX_WORKSPACE_LABEL]: ready.id }
      },
      repeatable: true
    })
    await bringBackChats(
      deps,
      {
        ...ready,
        machineId: ready.machineId,
        restoresWorkspace: true,
        workspaceId,
        ...keptChats(archived)
      },
      progressLoggingTo(deps.log)
    )
  } catch (cause) {
    await archiveAgain(deps, archived, workspaceId)
    await deps.cloud.request("DELETE", `/api/sandboxes/${created.id}`).catch(() => undefined)
    throw cause
  }
  await deps.cloud.request("DELETE", `/api/sandboxes/${archivedId}`)
  await deps.savedWork.remove(workspaceId)
  await deps.savedChats.remove(workspaceId)
}

const untilReady = async (deps: CloudRestoreDeps, id: string): Promise<Ready> => {
  let remaining = WAIT_ROUNDS
  while (remaining > 0) {
    const sandbox = decodeWait(
      await deps.cloud.request("POST", `/api/sandboxes/${id}/wait`, { timeoutMs: WAIT_MS })
    )
    if (
      sandbox.state === "ready" &&
      sandbox.machineId !== undefined &&
      sandbox.remoteProjectId !== undefined
    )
      return { ...sandbox, machineId: sandbox.machineId, remoteProjectId: sandbox.remoteProjectId }
    if (sandbox.state !== "cloning") remaining -= 1
    if (sandbox.state === "failed" || sandbox.state === "archived")
      throw new Error(sandbox.error ?? `${sandbox.name} didn't start`)
  }
  throw new Error("the new sandbox took too long to start")
}

const archiveAgain = async (deps: CloudRestoreDeps, archived: Sandbox, workspaceId: string) => {
  await deps.localWorkspaces.keepArchived({
    workspaceId,
    name: archived.workspaceName ?? archived.name,
    projectId: archived.projectId,
    sandboxId: archived.id,
    ...(archived.archivedAt === undefined ? {} : { archivedAt: archived.archivedAt })
  })
}

const keptChats = (archived: Sandbox): Pick<Sandbox, "hasSavedChats" | "chatsLost"> => ({
  ...(archived.hasSavedChats === true ? { hasSavedChats: true } : {}),
  ...(archived.chatsLost === undefined ? {} : { chatsLost: archived.chatsLost })
})

const progressLoggingTo = (log: (line: string) => void): SandboxSetupProgress => ({
  stage: () => {},
  log: (line) => log(line),
  lines: () => [],
  output: () => {},
  flush: () => {},
  redact: () => {},
  finish: () => {}
})
