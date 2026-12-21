import {
  SANDBOX_ENVIRONMENT_APPLY_PATHS,
  MACHINE_ENVIRONMENT_NAMESPACES,
  SKILLS_NAMESPACE,
  type MachineEnvironmentNamespace,
  type Sandbox
} from "@codevisor/api"
import { withCloudPointers } from "@codevisor/harness-manager/sign-ins"
import type { SandboxBatchRequest, SandboxBatchResult } from "@codevisor/sandboxes/core"
import type { SyncEntryRecord } from "@codevisor/sync/entries"

import type { MachineEnvironment } from "./environment.js"
import { messageOf } from "./errors.js"
import { field, type SandboxReach } from "./sandbox-reach.js"

export interface PushedEnvironment {
  readonly entries: number
  readonly skillBlobs: number
  readonly gitSignIns: number
  readonly failedSteps: ReadonlyArray<string>
}

const skillReconcile = { method: "POST", path: "/v1/sync/skills/reconcile" } as const
const maxBatchBytes = 2 * 1024 * 1024

const preferences = new Set<MachineEnvironmentNamespace>([
  "client-preferences",
  "bot-sections",
  "workspace-sections",
  "voice"
])
const startupNamespaces = MACHINE_ENVIRONMENT_NAMESPACES.filter((name) => !preferences.has(name))

export const selectsHarness = (sandbox: Sandbox): boolean =>
  (sandbox.platform === "win32" || sandbox.platform === "linux") &&
  !sandbox.restoreFrom &&
  !sandbox.restoresWorkspace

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
  platform: Sandbox["platform"],
  harnessId: string | undefined
): Promise<PushedEnvironment> => {
  const linuxStartup = platform === "linux"
  const names = linuxStartup ? startupNamespaces : MACHINE_ENVIRONMENT_NAMESPACES
  const [namespaces, signIns] = await Promise.all([
    environmentRequests(environment, names, harnessId),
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
  return {
    entries: namespaces.reduce((sum, request) => sum + request.body.entries.length, 0),
    skillBlobs,
    gitSignIns: signIns.length,
    failedSteps
  }
}

const environmentRequests = (
  environment: MachineEnvironment,
  names: ReadonlyArray<MachineEnvironmentNamespace>,
  harnessId?: string
) =>
  Promise.all(
    names.map(async (namespace) => {
      const all = await environment.entries(namespace)
      const entries =
        namespace === "harnesses" && harnessId
          ? all.filter((entry) => entry.key === harnessId)
          : all
      const pushed = namespace === SKILLS_NAMESPACE ? entries : withoutSealingKeys(entries)
      return { method: "PUT" as const, path: `/v1/sync/${namespace}`, body: { entries: pushed } }
    })
  )

export const pushHarness = async (
  reach: SandboxReach,
  environment: MachineEnvironment,
  harnessId: string
): Promise<void> => {
  const entries = (await environment.entries("harnesses")).filter(
    (entry) => entry.key === harnessId
  )
  if (entries.length === 0) return
  await send(reach, [
    { method: "PUT", path: "/v1/sync/harnesses", body: { entries: withoutSealingKeys(entries) } },
    { method: "POST", path: "/v1/sync/harnesses/reconcile" },
    { method: "POST", path: "/v1/sync/credentials/reconcile" }
  ])
}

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
