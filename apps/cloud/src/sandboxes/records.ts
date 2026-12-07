import { Sandbox } from "@codevisor/api"
import { Option, Schema } from "effect"

import { SandboxFailure } from "./errors.js"
import type { SandboxStore } from "./store.js"

const decodeSandbox = Schema.decodeUnknownOption(Sandbox)

export interface SandboxRecords {
  readonly list: () => Promise<ReadonlyArray<Sandbox>>
  readonly get: (id: string) => Promise<Sandbox | undefined>
  readonly existing: (id: string) => Promise<Sandbox>
  readonly put: (sandbox: Sandbox) => Promise<void>
  readonly remove: (id: string) => Promise<void>
}

export const sandboxRecords = (store: SandboxStore, userId: string): SandboxRecords => {
  const get = async (id: string) =>
    Option.getOrUndefined(decodeSandbox(await store.record(userId, id)))
  return {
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
