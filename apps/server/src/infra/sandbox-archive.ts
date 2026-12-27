import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"

import { PushedProjectBranch, SandboxProviderKind, type Sandbox } from "@codevisor/api"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { Schema } from "effect"

import { HttpFailure } from "../server-context.js"
import {
  CLOUD_TIMED_OUT,
  CloudSandboxError,
  type CloudSandboxClient
} from "./cloud-sandbox-client.js"
import { ArchiveFile, uploadArchiveFiles } from "./sandbox-archive-parts.js"
import { makeSavedChatsStore } from "./sandbox-saved-chats-store.js"
import { keepChats } from "./sandbox-saved-chats.js"

export const SandboxArchiveRequest = Schema.Struct({
  chunked: Schema.optional(Schema.Boolean),
  requireChats: Schema.optional(Schema.Boolean),
  checkpoint: Schema.optional(Schema.Boolean),
  sandboxId: Schema.String,
  name: Schema.String,
  provider: SandboxProviderKind,
  workspaceId: Schema.optional(Schema.String),
  remoteProjectId: Schema.optional(Schema.String),
  recipients: Schema.Array(Schema.Struct({ deviceId: Schema.String, publicKey: Schema.String }))
})
export type SandboxArchiveRequest = typeof SandboxArchiveRequest.Type

const metadata = {
  sandboxId: Schema.String,
  workspaceId: Schema.optional(Schema.String),
  workspaceName: Schema.optional(Schema.String),
  work: Schema.optional(Schema.Unknown)
}
export const SandboxArchivePayload = Schema.Union([
  Schema.Struct({
    ...metadata,
    format: Schema.Literal(1),
    chatFiles: Schema.Array(Schema.Struct({ path: Schema.String, data: Schema.String }))
  }),
  Schema.Struct({ ...metadata, format: Schema.Literal(2), chatFiles: Schema.Array(ArchiveFile) })
])
export type SandboxArchivePayload = typeof SandboxArchivePayload.Type

export interface LocalServer {
  readonly request: (method: string, path: string, body?: unknown) => Promise<unknown>
  readonly invoke: (tool: string, args: unknown) => Promise<unknown>
}

export interface SandboxArchiveDeps {
  readonly cloud: Pick<CloudSandboxClient, "identity" | "putText" | "request" | "putBytes">
  readonly dataDir: string
  readonly local: LocalServer
  readonly serverId: string
  readonly clock: { readonly now: () => number; readonly sleep: (ms: number) => Promise<void> }
  readonly log: (line: string) => void
}

export interface StoredArchive {
  readonly chats: number
  readonly work: boolean
}

export const ARCHIVE_UPLOAD_MAX_BYTES = 95_000_000

export const storeSandboxArchive = async (
  deps: SandboxArchiveDeps,
  request: SandboxArchiveRequest
): Promise<StoredArchive> => {
  const identity = await deps.cloud.identity()
  if (identity === undefined) throw new Error("this sandbox isn't connected to Codevisor Cloud")
  if (request.recipients.length === 0) throw new Error("there's no machine to seal it for")
  const branch = await branchOf(deps, request)
  const folder = await mkdtemp(join(tmpdir(), "codevisor-sandbox-archive-"))
  try {
    const workspaceName =
      request.workspaceId && (await workspaceNameOf(deps.local, request.workspaceId))
    const saved = await saveChatsInto(deps, request, folder)
    const { chats, root, paths } = saved
    if ((request.checkpoint || request.requireChats) && chats === 0)
      throw new Error("No chats to checkpoint")
    const info = {
      sandboxId: request.sandboxId,
      ...(request.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }),
      ...(workspaceName === undefined ? {} : { workspaceName }),
      ...(branch === undefined ? {} : { work: { branch } })
    }
    let payload: SandboxArchivePayload
    if (request.chunked) {
      const chatFiles = await uploadArchiveFiles(
        deps.cloud,
        identity,
        deps.dataDir,
        request.sandboxId,
        root,
        paths
      )
      payload = { format: 2, ...info, chatFiles }
    } else {
      payload = { format: 1, ...info, chatFiles: await inlineFiles(root, paths) }
    }
    const sealed = sealForDevices(
      identity.secretKey,
      request.recipients,
      new TextEncoder().encode(JSON.stringify(payload))
    )
    const upload = JSON.stringify(sealed)
    refuseTooLarge(upload.length)
    const url = `/api/machine/sandbox-archive/${encodeURIComponent(request.sandboxId)}`
    if (payload.format === 2) {
      const parts = [
        ...new Set(payload.chatFiles.flatMap((file) => file.parts.map((part) => part.digest)))
      ]
      await uploadArchive(deps, url + "/manifest", JSON.stringify({ sealed: upload, parts }))
    } else await uploadArchive(deps, url, upload)
    return { chats, work: branch !== undefined }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const decodeBranch = Schema.decodeUnknownSync(PushedProjectBranch)

const branchOf = async (
  { local, log }: SandboxArchiveDeps,
  { checkpoint, chunked, remoteProjectId, name, sandboxId }: SandboxArchiveRequest
): Promise<string | undefined> => {
  if ((checkpoint === true && !chunked) || remoteProjectId === undefined) return undefined
  try {
    const path = `/v1/projects/${remoteProjectId}/pushed-branch`
    return decodeBranch(await local.request("GET", path)).branch
  } catch (cause) {
    log(`Sandbox ${name} (${sandboxId}): couldn't read which branch it was on: ${String(cause)}`)
    return undefined
  }
}

const gatewayErrors = new Set([502, 503, 504])
const retryDelayMs = 1000

const isWorthRetrying = (cause: unknown): boolean =>
  cause instanceof CloudSandboxError &&
  gatewayErrors.has(cause.status) &&
  cause.code !== CLOUD_TIMED_OUT

const uploadArchive = async (
  deps: SandboxArchiveDeps,
  path: string,
  sealed: string
): Promise<void> => {
  try {
    await deps.cloud.putText(path, sealed)
  } catch (cause) {
    if (!isWorthRetrying(cause)) throw cause
    await deps.clock.sleep(retryDelayMs)
    await deps.cloud.putText(path, sealed)
  }
}

const base64Growth = 4 / 3

const uploadedSize = (fileBytes: number): number => fileBytes * base64Growth * base64Growth

const refuseTooLarge = (uploadBytes: number): void => {
  if (uploadBytes <= ARCHIVE_UPLOAD_MAX_BYTES) return
  throw new HttpFailure(
    413,
    `Its chats take ${megabytes(uploadBytes)} to upload, more than the ${megabytes(ARCHIVE_UPLOAD_MAX_BYTES)} Codevisor Cloud accepts`
  )
}

const megabytes = (bytes: number): string => `${String(Math.ceil(bytes / 1_000_000))} MB`

const workspaceNameOf = async (
  local: LocalServer,
  workspaceId: string
): Promise<string | undefined> => {
  const listed = await local.request("GET", "/v1/workspaces").catch(() => undefined)
  if (!Array.isArray(listed)) return undefined
  const found: unknown = listed.find(
    (workspace: unknown) =>
      typeof workspace === "object" &&
      workspace !== null &&
      String(Reflect.get(workspace, "id")).toLowerCase() === workspaceId.toLowerCase()
  )
  const name = typeof found === "object" && found !== null ? Reflect.get(found, "name") : undefined
  return typeof name === "string" && name.trim() !== "" ? name : undefined
}

const saveChatsInto = async (
  deps: SandboxArchiveDeps,
  request: SandboxArchiveRequest,
  folder: string
) => {
  const { workspaceId } = request
  const empty = { root: folder, paths: [] as string[], chats: 0 }
  if (!workspaceId) return empty
  const savedChats = makeSavedChatsStore(folder)
  const machine: Sandbox & { readonly machineId: string } = {
    id: request.sandboxId,
    provider: request.provider,
    name: request.name,
    projectId: request.remoteProjectId ?? "",
    state: "ready",
    createdAt: new Date(deps.clock.now()).toISOString(),
    machineId: deps.serverId
  }
  const kept = await keepChats(
    {
      savedChats,
      remoteTools: { call: (_machineId, tool, args) => deps.local.invoke(tool, args) },
      clock: deps.clock,
      log: deps.log
    },
    machine,
    workspaceId
  )
  if (kept.chatsLost !== undefined) throw new Error(kept.chatsLost)
  if (kept.hasSavedChats !== true) return empty
  const root = join(folder, "sandbox-saved-chats", workspaceId.toLowerCase())
  const paths = await filesUnder(root)
  const manifest = await savedChats.manifest(workspaceId)
  if (!manifest) throw new Error("Missing chat manifest")
  return { root, paths, chats: manifest.chats.length }
}

const inlineFiles = async (root: string, paths: readonly string[]) => {
  refuseTooLarge(uploadedSize(await totalSize(paths)))
  return Promise.all(
    paths.map(async (path) => ({
      path: relative(root, path),
      data: (await readFile(path)).toString("base64")
    }))
  )
}

const totalSize = async (paths: ReadonlyArray<string>): Promise<number> => {
  const sizes = await Promise.all(paths.map(async (path) => (await stat(path)).size))
  return sizes.reduce((total, size) => total + size, 0)
}

const filesUnder = async (folder: string): Promise<ReadonlyArray<string>> => {
  const entries = await readdir(folder, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(folder, entry.name)
      return entry.isDirectory() ? filesUnder(path) : [path]
    })
  )
  return nested.flat()
}

export const localRequest =
  (base: string): LocalServer["request"] =>
  async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(5 * 60_000)
    })
    const text = await response.text()
    if (!response.ok)
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 300)}`)
    return text === "" ? undefined : (JSON.parse(text) as unknown)
  }
