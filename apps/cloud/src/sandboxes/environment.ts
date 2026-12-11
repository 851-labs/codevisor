import {
  GitSignIn,
  isMachineEnvironmentNamespace,
  MACHINE_ENVIRONMENT_NAMESPACES,
  SKILLS_NAMESPACE
} from "@codevisor/api"
import { holdsCloudPointer } from "@codevisor/harness-manager/sign-ins"
import { mergeSyncEntries, type SyncEntryRecord } from "@codevisor/sync/entries"
import { Schema } from "effect"

import { SandboxFailure } from "./errors.js"
import type { SandboxStore } from "./store.js"

const SyncEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Unknown,
  deleted: Schema.optional(Schema.Boolean),
  timestamp: Schema.Struct({
    wallMs: Schema.Number,
    counter: Schema.Number,
    deviceId: Schema.String
  })
})
export const SyncEntries = Schema.Array(SyncEntry)
const decodeEntries = Schema.decodeUnknownSync(SyncEntries)

const decodeGitSignIn = Schema.decodeUnknownOption(GitSignIn)

export interface EnvironmentStatus {
  readonly namespaces: ReadonlyArray<{ readonly namespace: string; readonly entries: number }>
  readonly missingBlobs: ReadonlyArray<string>
  readonly gitHosts: ReadonlyArray<string>
}

export interface MachineEnvironment {
  readonly merge: (namespace: string, incoming: ReadonlyArray<SyncEntryRecord>) => Promise<number>
  readonly entries: (namespace: string) => Promise<ReadonlyArray<SyncEntryRecord>>
  readonly putBlob: (hash: string, bytes: Uint8Array) => Promise<void>
  readonly blob: (hash: string) => Promise<Uint8Array | undefined>
  readonly replaceGitSignIns: (signIns: ReadonlyArray<GitSignIn>) => Promise<void>
  readonly gitSignIns: () => Promise<ReadonlyArray<GitSignIn>>
  readonly status: () => Promise<EnvironmentStatus>
}

const BLOB_HASH = /^[a-f0-9]{64}$/

export const machineEnvironment = (store: SandboxStore, userId: string): MachineEnvironment => {
  const entries = async (namespace: string): Promise<ReadonlyArray<SyncEntryRecord>> => {
    const stored = await store.secret(userId, "environment", namespace)
    return stored === undefined ? [] : decodeEntries(stored)
  }
  const referencedBlobs = async (): Promise<ReadonlyArray<string>> =>
    (await entries(SKILLS_NAMESPACE)).flatMap((entry) => {
      const hash = blobHashOf(entry)
      return hash === undefined ? [] : [hash]
    })
  const gitSignIns = async (): Promise<ReadonlyArray<GitSignIn>> => {
    const hosts = await store.secretNames(userId, "git-sign-in")
    const stored = await Promise.all(hosts.map((host) => store.secret(userId, "git-sign-in", host)))
    return stored.flatMap((value) => {
      const decoded = decodeGitSignIn(value)
      return decoded._tag === "Some" ? [decoded.value] : []
    })
  }
  return {
    merge: async (namespace, incoming) => {
      if (!isMachineEnvironmentNamespace(namespace)) {
        throw new SandboxFailure(400, `${namespace} isn't part of a machine's environment`)
      }
      const sealed = incoming.filter((entry) => !holdsCloudPointer(entry.value))
      const { merged, changed } = mergeSyncEntries(await entries(namespace), sealed)
      if (changed.length > 0) await store.putSecret(userId, "environment", namespace, merged)
      return changed.length
    },
    entries,
    putBlob: async (hash, bytes) => {
      if (!BLOB_HASH.test(hash)) throw new SandboxFailure(400, "That isn't a skill blob hash")
      await store.putSecret(userId, "skill-blob", hash, { bytes: base64(bytes) })
    },
    blob: async (hash) => {
      const stored = await store.secret(userId, "skill-blob", hash)
      if (typeof stored !== "object" || stored === null || !("bytes" in stored)) return undefined
      return typeof stored.bytes === "string" ? unbase64(stored.bytes) : undefined
    },
    replaceGitSignIns: async (signIns) => {
      const wanted = new Set(signIns.map((signIn) => signIn.host))
      for (const host of await store.secretNames(userId, "git-sign-in")) {
        if (!wanted.has(host)) await store.removeSecret(userId, "git-sign-in", host)
      }
      for (const signIn of signIns)
        await store.putSecret(userId, "git-sign-in", signIn.host, signIn)
    },
    gitSignIns,
    status: async () => {
      const stored = new Set(await store.secretNames(userId, "skill-blob"))
      const namespaces = await Promise.all(
        MACHINE_ENVIRONMENT_NAMESPACES.map(async (namespace) => ({
          namespace,
          entries: (await entries(namespace)).length
        }))
      )
      return {
        namespaces,
        missingBlobs: (await referencedBlobs()).filter((hash) => !stored.has(hash)),
        gitHosts: (await gitSignIns()).map((signIn) => signIn.host)
      }
    }
  }
}

export const decodeSyncEntries = (raw: unknown): ReadonlyArray<SyncEntryRecord> => {
  try {
    return decodeEntries(raw)
  } catch {
    throw new SandboxFailure(400, "Those sync entries aren't in the expected shape")
  }
}

const blobHashOf = (entry: SyncEntryRecord): string | undefined => {
  if (entry.deleted === true) return undefined
  const { value } = entry
  if (typeof value !== "object" || value === null || !("hash" in value)) return undefined
  return typeof value.hash === "string" && BLOB_HASH.test(value.hash) ? value.hash : undefined
}

const base64 = (bytes: Uint8Array): string => {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const unbase64 = (encoded: string): Uint8Array =>
  Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
