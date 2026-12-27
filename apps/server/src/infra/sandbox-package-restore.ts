import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FLEET_SANDBOX_CHATS_PATH, SandboxProviderKind } from "@codevisor/api"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { SAVED_CHAT_FORMAT } from "@codevisor/db"
import { Schema } from "effect"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { unpackArchive } from "./sandbox-archive-import.js"
import { SandboxArchivePayload, type LocalServer } from "./sandbox-archive.js"
import { askSandbox } from "./sandbox-remote-calls.js"
import { makeSavedChatsStore } from "./sandbox-saved-chats-store.js"
import { bringBackChats } from "./sandbox-saved-chats.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import { SANDBOX_WORKSPACE_LABEL } from "./sandbox-workspace.js"

export const SandboxRestoreRequest = Schema.Struct({
  archivedId: Schema.String,
  sandboxId: Schema.String,
  remoteProjectId: Schema.String,
  name: Schema.String,
  provider: SandboxProviderKind,
  workspaceId: Schema.optional(Schema.String)
})
export type SandboxRestoreRequest = typeof SandboxRestoreRequest.Type

export interface PackageRestoreDeps {
  readonly cloud: Pick<CloudSandboxClient, "identity" | "request" | "getBytes">
  readonly local: LocalServer
  readonly serverId: string
  readonly clock: { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> }
  readonly log: (line: string) => void
}

export interface RestoredPackage {
  readonly workspaceId: string
  readonly chats: boolean
  readonly work: boolean
}

const decodePayload = Schema.decodeUnknownSync(Schema.fromJsonString(SandboxArchivePayload))
const decodeClaimed = Schema.decodeUnknownSync(Schema.Struct({ sealed: Schema.String }))

export const restoreSandboxPackage = async (
  deps: PackageRestoreDeps,
  request: SandboxRestoreRequest
): Promise<RestoredPackage> => {
  const identity = await deps.cloud.identity()
  if (identity === undefined) throw new Error("this sandbox isn't connected to Codevisor Cloud")
  const { sealed: raw } = decodeClaimed(
    await deps.cloud.request(
      "POST",
      `/api/machine/sandbox-archives/${request.archivedId}/claim?format=2`
    )
  )
  const sealed = parseSealedPackage(raw)
  const payload = decodePayload(
    new TextDecoder().decode(
      openForDevice(identity.secretKey, identity.deviceId, sealed.sender, sealed)
    )
  )
  if (payload.sandboxId !== request.archivedId)
    throw new Error("that package is for another sandbox")
  if (
    request.workspaceId &&
    payload.workspaceId &&
    payload.workspaceId.toLowerCase() !== request.workspaceId.toLowerCase()
  )
    throw new Error("Wrong workspace for this archive")
  const workspaceId = payload.workspaceId ?? request.workspaceId
  if (workspaceId === undefined) throw new Error("that package has no workspace to restore")
  const folder = await mkdtemp(join(tmpdir(), "codevisor-sandbox-restore-"))
  try {
    await unpackArchive(
      deps.cloud,
      payload,
      join(folder, "sandbox-saved-chats", workspaceId.toLowerCase())
    )
    const tools = {
      savedChats: makeSavedChatsStore(folder),
      remoteTools: {
        call: (_machineId: string, tool: string, args: unknown) => deps.local.invoke(tool, args)
      },
      clock: deps.clock,
      log: deps.log
    }
    const call = (tool: string, args: unknown) =>
      askSandbox(tools, { machineId: deps.serverId, tool, args, repeatable: true })
    if (payload.work !== undefined) {
      await call(FLEET_SANDBOX_CHATS_PATH, {
        action: "restore_work",
        format: SAVED_CHAT_FORMAT,
        projectId: request.remoteProjectId,
        work: payload.work
      })
    }
    await deps.local.request("PUT", `/v1/workspaces/${workspaceId}`, {
      projectId: request.remoteProjectId,
      name: payload.workspaceName ?? request.name,
      hasCustomName: false,
      labels: { [SANDBOX_WORKSPACE_LABEL]: request.sandboxId }
    })
    const chats = payload.chatFiles.length > 0
    await bringBackChats(
      tools,
      {
        id: request.sandboxId,
        provider: request.provider,
        name: request.name,
        projectId: request.remoteProjectId,
        state: "ready",
        createdAt: new Date(deps.clock.now()).toISOString(),
        machineId: deps.serverId,
        restoresWorkspace: true,
        workspaceId,
        ...(chats ? { hasSavedChats: true } : {})
      },
      quietProgress(deps.log)
    )
    return { workspaceId, chats, work: payload.work !== undefined }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const quietProgress = (log: (line: string) => void): SandboxSetupProgress => ({
  stage: () => {},
  log: (line) => log(line),
  lines: () => [],
  output: () => {},
  flush: () => {},
  redact: () => {},
  finish: () => {}
})
