import { Sandbox } from "@codevisor/api"
import { Option, Schema } from "effect"

import { SandboxFailure } from "./errors.js"
import type { SandboxStore } from "./store.js"

const StoredSandbox = Schema.Struct({
  ...Sandbox.fields,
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
}

export const sandboxRecords = (store: SandboxStore, userId: string): SandboxRecords => {
  const get = async (id: string) =>
    Option.getOrUndefined(decodeSandbox(await store.record(userId, id)))
  return {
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
    remove: (id) => store.removeRecord(userId, id)
  }
}

export const isStanding = (sandbox: Sandbox): boolean =>
  sandbox.state !== "archived" && sandbox.state !== "failed"
