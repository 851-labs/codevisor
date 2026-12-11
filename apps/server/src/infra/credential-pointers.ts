import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import {
  holdsCloudPointer,
  isCloudCredential,
  isSharedTokenBundle,
  SharedCredentialError,
  withCloudPointers,
  withoutRefreshToken,
  type CredentialPointer,
  type SharedCredentialReference,
  type SharedCredentialVault,
  type SharedTokenBundle
} from "@codevisor/harness-manager"
import type { SyncEntryRecord } from "@codevisor/sync"

import {
  CloudSandboxError,
  makeCloudSandboxClient,
  type CloudSandboxClient
} from "./cloud-sandbox-client.js"

export interface CloudSignIns {
  readonly token: (credentialId: string, rejected?: string) => Promise<SharedTokenBundle>
}

export const sealedCredential = (pointer: CredentialPointer): SharedCredentialReference => {
  if (isCloudCredential(pointer)) throw new SharedCredentialError("reauthenticate")
  return pointer
}

const CLOUD_SIGN_INS_MARKER = "cloud-sign-ins"

export const signsInFromCloud = (
  dataDir: string,
  env: Readonly<Record<string, string | undefined>>
): boolean => {
  const marker = join(dataDir, CLOUD_SIGN_INS_MARKER)
  if (env.CODEVISOR_CLOUD_SIGN_INS !== "1") return existsSync(marker)
  writeFileSync(marker, "1\n", { mode: 0o600 })
  return true
}

export const sandboxSignIns = (
  dataDir: string,
  env: Readonly<Record<string, string | undefined>>
): CloudSignIns | undefined =>
  signsInFromCloud(dataDir, env)
    ? cloudSignIns(makeCloudSandboxClient({ dataDir, env }))
    : undefined

export const admittedSyncEntries = (
  signInsFromCloud: boolean,
  entries: ReadonlyArray<SyncEntryRecord>
): ReadonlyArray<SyncEntryRecord> =>
  signInsFromCloud
    ? entries.map((entry) => ({ ...entry, value: withCloudPointers(entry.value) }))
    : entries.filter((entry) => !holdsCloudPointer(entry.value))

export const cloudSignIns = (client: Pick<CloudSandboxClient, "request">): CloudSignIns => ({
  token: async (credentialId, rejected) => {
    let current: unknown
    try {
      current = await client.request(
        "POST",
        `/api/machine/sandbox-credentials/${encodeURIComponent(credentialId)}/token`,
        rejected === undefined ? {} : { rejected }
      )
    } catch (cause) {
      if (cause instanceof CloudSandboxError && (cause.status === 404 || cause.status === 409)) {
        throw new SharedCredentialError("reauthenticate")
      }
      throw new SharedCredentialError("offline")
    }
    if (!isSharedTokenBundle(current)) throw new SharedCredentialError("offline")
    return withoutRefreshToken(current)
  }
})

export type PointerVault = Omit<SharedCredentialVault, "token" | "revoke" | "publishExternal"> & {
  readonly token: (pointer: CredentialPointer, rejected?: string) => Promise<SharedTokenBundle>
  readonly revoke: (pointer: CredentialPointer) => Promise<void>
  readonly publishExternal: (pointer: CredentialPointer, bundle: SharedTokenBundle) => Promise<void>
}

export const pointerVault = (
  vault: SharedCredentialVault,
  cloud: CloudSignIns | undefined
): PointerVault => ({
  create: (bundle) => vault.create(bundle),
  claim: (...args) => vault.claim(...args),
  confirm: (...args) => vault.confirm(...args),
  invalidate: (...args) => vault.invalidate(...args),
  token: async (pointer, rejected) => {
    if (!isCloudCredential(pointer)) return vault.token(pointer, rejected)
    if (cloud === undefined) throw new SharedCredentialError("reauthenticate")
    return cloud.token(pointer.id, rejected)
  },
  revoke: async (pointer) => {
    if (!isCloudCredential(pointer)) await vault.revoke(pointer)
  },
  publishExternal: async (pointer, bundle) => {
    if (!isCloudCredential(pointer)) await vault.publishExternal(pointer, bundle)
  }
})
