import { createHash } from "node:crypto"

import {
  MACHINE_ENVIRONMENT_NAMESPACES,
  SandboxConsentResponse,
  type UploadedProject
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { holdsCloudPointer } from "@codevisor/harness-manager"
import type { BlobStore } from "@codevisor/sync"
import { Schema } from "effect"

import { run } from "../server-context.js"
import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import type { SavedGitSignIns } from "./git-sign-ins.js"

export interface EnvironmentUploadDeps {
  readonly db: Pick<CodevisorDatabaseService, "getSyncEntries">
  readonly blobs: Pick<BlobStore, "has" | "read">
  readonly gitSignIns: SavedGitSignIns
  readonly cloud: Pick<CloudSandboxClient, "request" | "putBytes">
  readonly projects: () => Promise<ReadonlyArray<UploadedProject>>
}

export type EnvironmentUploadResult = "waiting-for-consent" | "uploaded"

const EnvironmentStatus = Schema.Struct({
  namespaces: Schema.Array(Schema.Struct({ namespace: Schema.String, entries: Schema.Number })),
  missingBlobs: Schema.Array(Schema.String),
  gitHosts: Schema.Array(Schema.String),
  holdsProjects: Schema.optional(Schema.Boolean)
})
const decodeConsent = Schema.decodeUnknownSync(SandboxConsentResponse)
const decodeStatus = Schema.decodeUnknownSync(EnvironmentStatus)

const fingerprint = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex")

export const makeEnvironmentUpload = (deps: EnvironmentUploadDeps) => {
  const sent = new Map<string, string>()

  const sendOnce = async (name: string, value: unknown, send: () => Promise<unknown>) => {
    const print = fingerprint(value)
    if (sent.get(name) === print) return
    await send()
    sent.set(name, print)
  }

  const status = async () =>
    decodeStatus(await deps.cloud.request("GET", "/api/sandbox-environment"))

  const uploadNamespaces = async (held: ReadonlyMap<string, number>) => {
    for (const namespace of MACHINE_ENVIRONMENT_NAMESPACES) {
      const entries = (await run(deps.db.getSyncEntries(namespace))).filter(
        (entry) => !holdsCloudPointer(entry.value)
      )
      if ((held.get(namespace) ?? 0) < entries.length) sent.delete(namespace)
      await sendOnce(namespace, entries, () =>
        deps.cloud.request("PUT", `/api/sandbox-environment/namespaces/${namespace}`, { entries })
      )
    }
  }

  const uploadMissingBlobs = async () => {
    for (const hash of (await status()).missingBlobs) {
      if (!deps.blobs.has(hash)) continue
      await deps.cloud.putBytes(
        `/api/sandbox-environment/blobs/${hash}`,
        await deps.blobs.read(hash)
      )
    }
  }

  const uploadGitSignIns = async (heldHosts: ReadonlyArray<string>) => {
    const signIns = await deps.gitSignIns.saved()
    if (signIns.length === 0) return
    if (signIns.some((signIn) => !heldHosts.includes(signIn.host))) sent.delete("git")
    await sendOnce("git", signIns, () =>
      deps.cloud.request("PUT", "/api/sandbox-environment/git", { signIns })
    )
  }

  const uploadProjects = async (held: boolean | undefined) => {
    if (held === undefined) return
    if (!held) sent.delete("projects")
    const projects = await deps.projects()
    await sendOnce("projects", projects, () =>
      deps.cloud.request("PUT", "/api/sandbox-environment/projects", { projects })
    )
  }

  return {
    upload: async (): Promise<EnvironmentUploadResult> => {
      const consent = decodeConsent(await deps.cloud.request("GET", "/api/sandbox-consent"))
      if (!consent.agreed) {
        sent.clear()
        return "waiting-for-consent"
      }
      const before = await status()
      await uploadNamespaces(
        new Map(before.namespaces.map((stored) => [stored.namespace, stored.entries]))
      )
      await uploadMissingBlobs()
      await uploadGitSignIns(before.gitHosts)
      await uploadProjects(before.holdsProjects)
      return "uploaded"
    }
  }
}

const UPLOAD_EVERY_MS = 2 * 60 * 1000
const FIRST_UPLOAD_AFTER_MS = 15 * 1000
const NUDGE_AFTER_MS = 2 * 1000

export const scheduleEnvironmentUpload = (
  deps: EnvironmentUploadDeps,
  log: (line: string) => void,
  afterAgreed: () => Promise<void>
): { readonly nudge: () => void } => {
  const environment = makeEnvironmentUpload(deps)
  let running = false
  let lastFailure: string | undefined
  const tick = (): void => {
    if (running) return
    running = true
    environment
      .upload()
      .then(async (result) => {
        if (result === "uploaded") await afterAgreed()
        lastFailure = undefined
      })
      .catch((cause: unknown) => {
        const message = cause instanceof Error ? cause.message : String(cause)
        if (message !== lastFailure)
          log(`Uploading this machine's environment for sandboxes failed: ${message}`)
        lastFailure = message
      })
      .finally(() => {
        running = false
      })
  }
  setTimeout(tick, FIRST_UPLOAD_AFTER_MS).unref()
  setInterval(tick, UPLOAD_EVERY_MS).unref()
  let soon: ReturnType<typeof setTimeout> | undefined
  return {
    nudge: () => {
      if (soon !== undefined) clearTimeout(soon)
      soon = setTimeout(tick, NUDGE_AFTER_MS)
      soon.unref()
    }
  }
}

export const uploadedProjects = (
  projects: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly repoUrl?: string | undefined
    readonly isScratch?: boolean | undefined
    readonly isBot?: boolean | undefined
  }>
): ReadonlyArray<UploadedProject> =>
  projects
    .filter((project) => project.isScratch !== true && project.isBot !== true)
    .map((project) => ({
      id: project.id,
      name: project.name,
      ...(project.repoUrl === undefined ? {} : { repoUrl: project.repoUrl })
    }))
