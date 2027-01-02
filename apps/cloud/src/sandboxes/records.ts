import { Sandbox } from "@codevisor/api"
import { Option, Schema } from "effect"

import { SandboxFailure } from "./errors.js"
import type { SandboxStore } from "./store.js"

const moveProgress = {
  owner: Schema.optionalKey(Schema.String),
  retryAt: Schema.optionalKey(Schema.Number)
}

const SandboxMove = Schema.Union([
  Schema.Struct({ state: Schema.Literal("listing"), ...moveProgress }),
  Schema.Struct({
    state: Schema.Literal("archiving"),
    files: Schema.String,
    anew: Schema.optionalKey(Schema.Literal(true)),
    ...moveProgress
  }),
  Schema.Struct({
    state: Schema.Literal("comparing"),
    files: Schema.String,
    copy: Schema.String,
    anew: Schema.optionalKey(Schema.Literal(true)),
    ...moveProgress
  }),
  Schema.Struct({ state: Schema.Literal("moved"), original: Schema.String })
])
export type SandboxMove = typeof SandboxMove.Type

const PendingDeletion = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("refused"),
    retryAt: Schema.Number,
    savedAt: Schema.Number,
    hasSavedChats: Schema.Boolean,
    hasSavedWork: Schema.Boolean,
    asked: Schema.optionalKey(Schema.Literal(true))
  }),
  Schema.Struct({ state: Schema.Literal("woken"), until: Schema.Number })
])
export type PendingDeletion = typeof PendingDeletion.Type

const StoredSandbox = Schema.Struct({
  ...Sandbox.fields,
  deletion: Schema.optional(PendingDeletion),
  madeIn: Schema.optional(Schema.String),
  unseenDeleteAskedAt: Schema.optional(Schema.Number),
  discardsChats: Schema.optional(Schema.Literal(true)),
  undeletedFor: Schema.optional(Schema.Literals(["workspace", "explicit"])),
  runner: Schema.optional(
    Schema.Struct({
      projectId: Schema.String,
      harnessId: Schema.optionalKey(Schema.Literals(["codex", "claude-code"])),
      accountId: Schema.String,
      managedServer: Schema.optionalKey(Schema.Literal(true)),
      archiveBase: Schema.NonEmptyString
    })
  ),
  runnerUpdate: Schema.optional(
    Schema.Struct({
      state: Schema.Literals(["draining", "failed"]),
      targetVersion: Schema.String,
      attempt: Schema.optionalKey(Schema.String),
      managedServer: Schema.optionalKey(Schema.Literal(true)),
      message: Schema.optional(Schema.String),
      at: Schema.String
    })
  ),
  move: Schema.optional(SandboxMove),
  checkpointAt: Schema.optional(Schema.Number),
  sharedAccountsVersion: Schema.optional(Schema.String),
  replacingDevice: Schema.optional(Schema.String),
  previousDeviceIds: Schema.optional(Schema.Array(Schema.String)),
  provisionId: Schema.optional(Schema.String),
  cloneId: Schema.optional(Schema.String),
  setupOwner: Schema.optional(Schema.String),
  setupAction: Schema.optional(Schema.Literals(["placing", "starting", "restoring", "restored"])),
  cancelled: Schema.optional(Schema.Boolean)
})
export type StoredSandbox = typeof StoredSandbox.Type
export const parseStoredSandbox = Schema.decodeUnknownSync(Schema.fromJsonString(StoredSandbox))
const decodeSandbox = Schema.decodeUnknownOption(StoredSandbox)

export interface SandboxRecords {
  readonly claimMove: (id: string, owner: string) => Promise<StoredSandbox | undefined>
  readonly claimSetup: (
    id: string,
    owner: string,
    successor: string
  ) => Promise<StoredSandbox | undefined>
  readonly list: () => Promise<ReadonlyArray<StoredSandbox>>
  readonly get: (id: string) => Promise<StoredSandbox | undefined>
  readonly existing: (id: string) => Promise<StoredSandbox>
  readonly put: (sandbox: StoredSandbox) => Promise<void>
  readonly remove: (id: string) => Promise<void>
  readonly since: (read: StoredSandbox) => SandboxRecords
}

export class SandboxChanged extends Error {
  override readonly name = "SandboxChanged"
}

export const sandboxRecords = (store: SandboxStore, userId: string): SandboxRecords => {
  const get = async (id: string) =>
    Option.getOrUndefined(decodeSandbox(await store.record(userId, id)))
  const records: SandboxRecords = {
    claimMove: async (id, owner) =>
      Option.getOrUndefined(decodeSandbox(await store.moves.claim({ userId, id, owner }))),
    claimSetup: async (id, owner, successor) =>
      Option.getOrUndefined(
        decodeSandbox(await store.setups.claim({ userId, id, owner }, successor))
      ),
    list: async () =>
      (await store.records(userId))
        .flatMap((raw) => Option.toArray(decodeSandbox(raw)))
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)),
    get,
    existing: async (id) => {
      const found = await get(id)
      if (found === undefined) throw new SandboxFailure(404, `No sandbox ${id}`)
      return found
    },
    put: (sandbox) => store.putRecord(userId, sandbox.id, sandbox),
    remove: (id) => store.removeRecord(userId, id),
    since: (read) => {
      let last = read
      return {
        ...records,
        put: async (next) => {
          if (!(await store.replaceRecord(userId, read.id, last, next)))
            throw new SandboxChanged(`${read.name} changed while Codevisor was checking on it`)
          last = next
        }
      }
    }
  }
  return records
}

export const isStanding = (sandbox: Sandbox): boolean =>
  sandbox.state !== "archived" && sandbox.state !== "failed"
