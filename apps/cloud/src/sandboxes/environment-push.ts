import { MACHINE_ENVIRONMENT_NAMESPACES, SKILLS_NAMESPACE } from "@codevisor/api"
import type { SyncEntryRecord } from "@codevisor/sync/entries"

import type { MachineEnvironment } from "./environment.js"
import { messageOf } from "./errors.js"
import { field, type SandboxReach } from "./sandbox-reach.js"

const applyPaths = [
  "/v1/sync/mcps/reconcile",
  "/v1/sync/harnesses/reconcile",
  "/v1/sync/plugins/reconcile",
  "/v1/sync/credentials/reconcile",
  "/v1/sync/accounts/publish"
]

export interface PushedEnvironment {
  readonly entries: number
  readonly skillBlobs: number
  readonly gitHosts: ReadonlyArray<string>
  readonly failedSteps: ReadonlyArray<string>
}

export const pushEnvironment = async (
  reach: SandboxReach,
  environment: MachineEnvironment
): Promise<PushedEnvironment> => {
  let entries = 0
  for (const namespace of MACHINE_ENVIRONMENT_NAMESPACES) {
    if (namespace === SKILLS_NAMESPACE) continue
    const pushed = withoutSealingKeys(await environment.entries(namespace))
    await reach.request("PUT", `/v1/sync/${namespace}`, { entries: pushed })
    entries += pushed.length
  }
  const failedSteps: string[] = []
  for (const path of applyPaths) {
    await reach.request("POST", path).catch((cause: unknown) => {
      failedSteps.push(`${path}: ${messageOf(cause)}`)
    })
  }
  const skills = await environment.entries(SKILLS_NAMESPACE)
  await reach.request("PUT", `/v1/sync/${SKILLS_NAMESPACE}`, { entries: skills })
  const skillBlobs = await pushSkillBlobs(reach, environment)
  const signIns = await environment.gitSignIns()
  if (signIns.length > 0) await reach.request("PUT", "/v1/git/auth/sign-ins", { signIns })
  return {
    entries: entries + skills.length,
    skillBlobs,
    gitHosts: signIns.map((signIn) => signIn.host),
    failedSteps
  }
}

const pushSkillBlobs = async (
  reach: SandboxReach,
  environment: MachineEnvironment
): Promise<number> => {
  const missing = missingBlobs(await reach.request("POST", "/v1/sync/skills/reconcile"))
  let uploaded = 0
  for (const hash of missing) {
    const bytes = await environment.blob(hash)
    if (bytes === undefined) continue
    await reach.putBytes(`/v1/sync/blobs/${hash}`, bytes)
    uploaded += 1
  }
  if (uploaded > 0) await reach.request("POST", "/v1/sync/skills/reconcile")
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

export const withoutSealingKeys = (
  entries: ReadonlyArray<SyncEntryRecord>
): ReadonlyArray<SyncEntryRecord> =>
  entries.map((entry) => ({ ...entry, value: unsealable(entry.value) }))

const unsealable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(unsealable)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === "credential" ? cloudCredential(inner) : unsealable(inner)
    ])
  )
}

const cloudCredential = (credential: unknown): unknown => {
  const id = field(credential, "id")
  if (typeof id !== "string" || typeof field(credential, "key") !== "string")
    return unsealable(credential)
  return { id, cloud: true }
}
