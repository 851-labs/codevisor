import { mkdir, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, normalize } from "node:path"

import { SavedProjectWork, Sandbox, type CloudMachinePresence } from "@codevisor/api"
import {
  openForDevice,
  parseSealedPackage,
  reshareForDevices
} from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { SandboxArchivePayload } from "./sandbox-archive.js"
import type { SavedWorkStore } from "./sandbox-saved-work.js"
import type { SandboxDeps } from "./sandboxes.js"

export interface ArchiveImportDeps {
  readonly machines?: ReadonlyArray<CloudMachinePresence> | undefined
  readonly cloud: Pick<CloudSandboxClient, "identity" | "request">
  readonly dataDir: string
  readonly savedWork: Pick<SavedWorkStore, "put">
  readonly hasProject: (projectId: string) => Promise<boolean>
  readonly localWorkspaces: Pick<SandboxDeps["localWorkspaces"], "keepArchived">
  readonly log: (line: string) => void
}

const decodeSandboxes = Schema.decodeUnknownSync(Schema.Array(Sandbox))
const decodePayload = Schema.decodeUnknownSync(Schema.fromJsonString(SandboxArchivePayload))
const decodeWork = Schema.decodeUnknownSync(SavedProjectWork)
const Claimed = Schema.Struct({ sealed: Schema.String })
const decodeClaimed = Schema.decodeUnknownSync(Claimed)

type Saved = Sandbox & { readonly workspaceId: string }

const awaitsSaving = (sandbox: Sandbox): sandbox is Saved =>
  sandbox.state === "archived" &&
  sandbox.workspaceId !== undefined &&
  (sandbox.hasSavedChats === true || sandbox.hasSavedWork === true)

export const importSandboxArchives = async (deps: ArchiveImportDeps): Promise<number> => {
  const identity = await deps.cloud.identity()
  if (identity === undefined) return 0
  let imported = 0
  for (const sandbox of decodeSandboxes(await deps.cloud.request("GET", "/api/sandboxes"))) {
    try {
      if (sandbox.cloudRecovery) continue
      if (
        (sandbox.state === "bootstrapping" ||
          sandbox.state === "syncing" ||
          sandbox.state === "cloning") &&
        sandbox.createdOn === "codevisor-cloud" &&
        sandbox.keptInCloud &&
        sandbox.restoresWorkspace &&
        sandbox.restoreFrom === sandbox.id
      ) {
        await shareCheckpoint(deps, identity, sandbox)
        continue
      }
      if (!awaitsSaving(sandbox)) continue
      if (!(await deps.hasProject(sandbox.projectId))) continue
      if (await importOne(deps, identity, sandbox)) imported += 1
    } catch (cause) {
      deps.log(
        `Saving sandbox ${sandbox.id}'s chats and work here failed: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
  }
  return imported
}

const shareCheckpoint = async (
  deps: ArchiveImportDeps,
  identity: { readonly secretKey: string; readonly deviceId: string },
  sandbox: Sandbox
) => {
  const target = deps.machines?.find((machine) => machine.deviceId === sandbox.deviceId)
  if (
    target?.ephemeral?.ownerDeviceId !== "codevisor-cloud" ||
    target.ephemeral.provider !== sandbox.provider
  )
    return
  const path = `/api/sandbox-archives/${encodeURIComponent(sandbox.id)}`
  const sealed = parseSealedPackage(decodeClaimed(await deps.cloud.request("GET", path)).sealed)
  if (
    !sealed.recipients.some((item) => item.deviceId === identity.deviceId) ||
    sealed.recipients.some((item) => item.deviceId === target.deviceId)
  )
    return
  const recipients = reshareForDevices(
    identity.secretKey,
    identity.deviceId,
    sealed.sender,
    sealed,
    [target]
  )
  await deps.cloud.request("POST", path + "/recipients", { recipients })
}

const importOne = async (
  deps: ArchiveImportDeps,
  identity: { readonly secretKey: string; readonly deviceId: string },
  sandbox: Saved
): Promise<boolean> => {
  const claimed = await claim(deps, sandbox.id)
  if (claimed === undefined) return false
  const sealed = parseSealedPackage(claimed)
  const payload = decodePayload(
    new TextDecoder().decode(
      openForDevice(identity.secretKey, identity.deviceId, sealed.sender, sealed)
    )
  )
  if (payload.sandboxId !== sandbox.id)
    throw new Error(`the package for ${sandbox.id} is for another sandbox`)
  await keepLocally(deps, sandbox, payload)
  await deps.cloud.request("DELETE", `/api/machine/sandbox-archives/${sandbox.id}`)
  deps.log(`Saved the chats and work of sandbox ${sandbox.name} (${sandbox.id}) on this machine`)
  return true
}

const claim = async (deps: ArchiveImportDeps, sandboxId: string): Promise<string | undefined> => {
  try {
    const answer = await deps.cloud.request(
      "POST",
      `/api/machine/sandbox-archives/${sandboxId}/claim`
    )
    return decodeClaimed(answer).sealed
  } catch {
    return undefined
  }
}

const keepLocally = async (
  deps: ArchiveImportDeps,
  sandbox: Saved,
  payload: SandboxArchivePayload
): Promise<void> => {
  if (payload.work !== undefined)
    await deps.savedWork.put(sandbox.workspaceId, decodeWork(payload.work))
  const folder = join(deps.dataDir, "sandbox-saved-chats", sandbox.workspaceId.toLowerCase())
  for (const file of payload.chatFiles) {
    const path = join(folder, safeRelative(file.path))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, Buffer.from(file.data, "base64"), { mode: 0o600 })
  }
  const kept = await deps.localWorkspaces.keepArchived({
    workspaceId: sandbox.workspaceId,
    name: payload.workspaceName ?? sandbox.workspaceName ?? sandbox.name,
    projectId: sandbox.projectId,
    sandboxId: sandbox.id,
    ...(sandbox.archivedAt === undefined ? {} : { archivedAt: sandbox.archivedAt })
  })
  if (!kept) throw new Error(`couldn't keep the archived workspace for ${sandbox.id}`)
}

export const safeRelative = (path: string): string => {
  const normalized = normalize(path)
  if (isAbsolute(normalized) || normalized.startsWith("..") || normalized.includes("\0")) {
    throw new Error(`the package names a file outside its folder: ${path}`)
  }
  return normalized
}
