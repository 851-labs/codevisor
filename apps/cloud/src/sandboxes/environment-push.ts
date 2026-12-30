import {
  SANDBOX_ENVIRONMENT_APPLY_PATHS,
  MACHINE_ENVIRONMENT_NAMESPACES,
  SHARED_ACCOUNTS_NAMESPACE,
  SKILLS_NAMESPACE,
  type MachineEnvironmentNamespace,
  type Sandbox
} from "@codevisor/api"
import { withCloudPointers } from "@codevisor/harness-manager/sign-ins"
import type { SandboxBatchRequest, SandboxBatchResult } from "@codevisor/sandboxes/core"
import type { SyncEntryRecord } from "@codevisor/sync/entries"

import { sha256Hex } from "../tokens.js"
import type { MachineEnvironment } from "./environment.js"
import { messageOf } from "./errors.js"
import { field, type SandboxReach } from "./sandbox-reach.js"

export interface PushedEnvironment {
  readonly sharedAccountsVersion: string
  readonly entries: number
  readonly skillBlobs: number
  readonly gitSignIns: number
  readonly failedSteps: ReadonlyArray<string>
}

const skillReconcile = { method: "POST", path: "/v1/sync/skills/reconcile" } as const
const maxBatchBytes = 2 * 1024 * 1024
const sharedAccountsPath = `/v1/sync/${SHARED_ACCOUNTS_NAMESPACE}`

const accountsVersion = (entries: ReadonlyArray<SyncEntryRecord>) =>
  sha256Hex(JSON.stringify(entries.map(({ key, timestamp }) => [key, timestamp])))

export const pushSharedAccounts = async (
  reach: SandboxReach,
  environment: MachineEnvironment,
  previous: string | undefined
): Promise<string | undefined> => {
  const entries = await environment.entries(SHARED_ACCOUNTS_NAMESPACE)
  if (!entries.length) return previous
  const version = await accountsVersion(entries)
  if (version !== previous)
    await reach.request("PUT", sharedAccountsPath, { entries: withoutSealingKeys(entries) })
  return version
}

const preferences = new Set<MachineEnvironmentNamespace>([
  "client-preferences",
  "bot-sections",
  "workspace-sections",
  "voice"
])
const startupNamespaces = MACHINE_ENVIRONMENT_NAMESPACES.filter((name) => !preferences.has(name))

export const pushGitSignIns = async (
  reach: SandboxReach,
  environment: MachineEnvironment
): Promise<number> => {
  const signIns = await environment.gitSignIns()
  if (signIns.length) await reach.request("PUT", "/v1/git/auth/sign-ins", { signIns })
  return signIns.length
}

export const pushPreferences = async (
  reach: SandboxReach,
  environment: MachineEnvironment
): Promise<void> => {
  const requests = await environmentRequests(environment, [...preferences])
  const populated = requests.filter((request) => request.body.entries.length > 0)
  if (populated.length) await send(reach, populated)
}

export const pushEnvironment = async (
  reach: SandboxReach,
  environment: MachineEnvironment,
  platform: Sandbox["platform"]
): Promise<PushedEnvironment> => {
  const linuxStartup = platform === "linux"
  const names = linuxStartup ? startupNamespaces : MACHINE_ENVIRONMENT_NAMESPACES
  const [namespaces, signIns] = await Promise.all([
    environmentRequests(environment, names),
    linuxStartup ? [] : environment.gitSignIns()
  ])
  const requests: SandboxBatchRequest[] = [
    ...namespaces,
    ...SANDBOX_ENVIRONMENT_APPLY_PATHS.map((path) => ({
      method: "POST" as const,
      path,
      optional: true
    }))
  ]
  if (signIns.length > 0)
    requests.push({ method: "PUT", path: "/v1/git/auth/sign-ins", body: { signIns } })
  const { failedSteps, lastReply } = await send(reach, [...requests, skillReconcile])
  const skillBlobs = await pushSkillBlobs(reach, environment, missingBlobs(lastReply))
  const accounts = namespaces.find((request) => request.path === sharedAccountsPath)
  return {
    sharedAccountsVersion: await accountsVersion(accounts?.body.entries ?? []),
    entries: namespaces.reduce((sum, request) => sum + request.body.entries.length, 0),
    skillBlobs,
    gitSignIns: signIns.length,
    failedSteps
  }
}

const environmentRequests = (
  environment: MachineEnvironment,
  names: ReadonlyArray<MachineEnvironmentNamespace>
) =>
  Promise.all(
    names.map(async (namespace) => {
      const entries = await environment.entries(namespace)
      const pushed = namespace === SKILLS_NAMESPACE ? entries : withoutSealingKeys(entries)
      return { method: "PUT" as const, path: `/v1/sync/${namespace}`, body: { entries: pushed } }
    })
  )

const send = async (
  reach: SandboxReach,
  requests: ReadonlyArray<SandboxBatchRequest>
): Promise<SandboxBatchResult> => {
  if (reach.batch) return reach.batch(requests)
  const failedSteps: string[] = []
  let lastReply: unknown
  for (const { method, path, body, bytes, optional } of requests) {
    try {
      if (bytes) await reach.putBytes(path, bytes)
      else lastReply = await reach.request(method, path, body)
    } catch (cause) {
      if (!optional) throw cause
      failedSteps.push(`${path}: ${messageOf(cause)}`)
    }
  }
  return { failedSteps, lastReply }
}

const pushSkillBlobs = async (
  reach: SandboxReach,
  environment: MachineEnvironment,
  missing: ReadonlyArray<string>
): Promise<number> => {
  let uploaded = 0
  let size = 0
  const requests: SandboxBatchRequest[] = []
  for (const hash of missing) {
    const bytes = await environment.blob(hash)
    if (bytes === undefined) continue
    if (requests.length > 0 && size + bytes.length > maxBatchBytes) {
      await send(reach, requests.splice(0))
      size = 0
    }
    requests.push({ method: "PUT", path: `/v1/sync/blobs/${hash}`, bytes })
    size += bytes.length
    uploaded += 1
  }
  if (uploaded > 0) await send(reach, [...requests, skillReconcile])
  return uploaded
}

const missingBlobs = (status: unknown): ReadonlyArray<string> => {
  const blobs = field(status, "missingBlobs")
  if (!Array.isArray(blobs)) return []
  return blobs.flatMap((blob: unknown) => {
    const hash = field(blob, "hash")
    return typeof hash === "string" ? [hash] : []
  })
}

const withoutSealingKeys = (
  entries: ReadonlyArray<SyncEntryRecord>
): ReadonlyArray<SyncEntryRecord> =>
  entries.map((entry) => ({ ...entry, value: withCloudPointers(entry.value) }))
