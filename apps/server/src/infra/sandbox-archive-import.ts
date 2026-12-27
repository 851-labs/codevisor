import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, normalize } from "node:path"

import { SavedProjectWork, Sandbox, type CloudMachinePresence } from "@codevisor/api"
import {
  openForDevice,
  parseSealedPackage,
  reshareForDevices
} from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { downloadArchiveFile } from "./sandbox-archive-parts.js"
import { SandboxArchivePayload } from "./sandbox-archive.js"
import type { SavedWorkStore } from "./sandbox-saved-work.js"
import type { SandboxDeps } from "./sandboxes.js"

export interface ArchiveImportDeps {
  readonly machines?: ReadonlyArray<CloudMachinePresence> | undefined
  readonly cloud: Pick<CloudSandboxClient, "identity" | "request" | "getBytes">
  readonly dataDir: string
  readonly savedWork: Pick<SavedWorkStore, "put">
  readonly hasProject: (projectId: string) => Promise<boolean>
  readonly localWorkspaces: Pick<SandboxDeps["localWorkspaces"], "keepArchived">
  readonly log: (line: string) => void
}

const decodeSandboxes = Schema.decodeUnknownSync(Schema.Array(Sandbox))
const decodePayload = Schema.decodeUnknownSync(Schema.fromJsonString(SandboxArchivePayload))
const decodeWork = Schema.decodeUnknownSync(SavedProjectWork)
const Claimed = Schema.Struct({
  sealed: Schema.String,
  createdAt: Schema.optional(Schema.Number),
  canRetainChats: Schema.optional(Schema.Boolean)
})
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
        `Saving sandbox ${sandbox.id}'s chats here failed: ${cause instanceof Error ? cause.message : String(cause)}`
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

const onlyBranch = (work: unknown) =>
  work === undefined ||
  (typeof work === "object" &&
    work !== null &&
    Object.keys(work).length === 1 &&
    typeof Reflect.get(work, "branch") === "string")

const importOne = async (
  deps: ArchiveImportDeps,
  identity: { readonly secretKey: string; readonly deviceId: string },
  sandbox: Saved
): Promise<boolean> => {
  const claimed = await claim(deps, sandbox.id)
  if (claimed === undefined) return false
  const sealed = parseSealedPackage(claimed.sealed)
  const payload = decodePayload(
    new TextDecoder().decode(
      openForDevice(identity.secretKey, identity.deviceId, sealed.sender, sealed)
    )
  )
  if (payload.sandboxId !== sandbox.id)
    throw new Error(`the package for ${sandbox.id} is for another sandbox`)
  if (payload.format === 2 && !claimed.createdAt) throw new Error("Missing archive version")
  if (
    payload.format === 2 &&
    payload.workspaceId?.toLowerCase() !== sandbox.workspaceId.toLowerCase()
  )
    throw new Error("Wrong workspace for this archive")
  await keepLocally(deps, sandbox, payload)
  const version = claimed.createdAt === undefined ? "" : `?version=${claimed.createdAt}`
  const path = `/api/machine/sandbox-archives/${sandbox.id}`
  if (payload.format === 2) await deps.cloud.request("POST", path + "/received" + version)
  else if (
    claimed.canRetainChats &&
    claimed.createdAt &&
    payload.chatFiles.length &&
    onlyBranch(payload.work)
  )
    await deps.cloud.request("POST", path + "/received" + version + "&legacy=chats")
  else await deps.cloud.request("DELETE", path + version)
  deps.log(`Saved the chats of sandbox ${sandbox.name} (${sandbox.id}) on this machine`)
  return true
}

const claim = async (deps: ArchiveImportDeps, sandboxId: string) => {
  try {
    const answer = await deps.cloud.request(
      "POST",
      `/api/machine/sandbox-archives/${sandboxId}/claim?format=2&intent=import`
    )
    return decodeClaimed(answer)
  } catch {
    return undefined
  }
}

const keepLocally = async (
  deps: ArchiveImportDeps,
  sandbox: Saved,
  payload: SandboxArchivePayload
): Promise<void> => {
  const folder = join(deps.dataDir, "sandbox-saved-chats", sandbox.workspaceId.toLowerCase())
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(folder + ".import-")
  try {
    await unpackArchive(deps.cloud, payload, staging)
    if (payload.work !== undefined)
      await deps.savedWork.put(sandbox.workspaceId, decodeWork(payload.work))
    await installArchive(staging, folder)
  } finally {
    await rm(staging, { recursive: true, force: true })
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

const installArchive = async (staging: string, folder: string) => {
  const previous = staging + ".previous"
  const moved = await rename(folder, previous)
    .then(() => true)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false
      throw error
    })
  try {
    await rename(staging, folder)
  } catch (error) {
    if (moved) await rename(previous, folder)
    throw error
  }
  if (moved) await rm(previous, { recursive: true, force: true })
}

export const unpackArchive = async (
  cloud: Pick<CloudSandboxClient, "getBytes">,
  payload: SandboxArchivePayload,
  root: string
) => {
  if (payload.format === 2) {
    for (const file of payload.chatFiles)
      await downloadArchiveFile(cloud, payload.sandboxId, file, join(root, safeRelative(file.path)))
    return
  }
  for (const file of payload.chatFiles) {
    const path = join(root, safeRelative(file.path))
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, Buffer.from(file.data, "base64"), { mode: 0o600 })
  }
}

const safeRelative = (path: string): string => {
  const normalized = normalize(path)
  if (isAbsolute(normalized) || normalized.startsWith("..") || normalized.includes("\0")) {
    throw new Error(`the package names a file outside its folder: ${path}`)
  }
  return normalized
}
