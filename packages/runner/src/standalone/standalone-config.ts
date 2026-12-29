import { readFileSync } from "node:fs"
import { join } from "node:path"

import { ManagedRunnerSetup } from "@codevisor/api"
import { Schema } from "effect"

export const ManagedHarnessId = Schema.requiredKey(ManagedRunnerSetup.fields.harnessId)

const ManagedProject = Schema.Struct({
  sandboxId: Schema.NonEmptyString,
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  createdAt: Schema.NonEmptyString,
  folderPath: Schema.NonEmptyString,
  repoUrl: Schema.optionalKey(Schema.NonEmptyString),
  harnessId: ManagedRunnerSetup.fields.harnessId,
  accountId: Schema.NonEmptyString,
  credentialId: Schema.NonEmptyString
})

export type ManagedProject = typeof ManagedProject.Type

export const StandaloneConfig = Schema.Struct({
  project: Schema.optionalKey(ManagedProject),
  name: Schema.String,
  serverUrl: Schema.String,
  deviceId: Schema.String,
  publicKey: Schema.String,
  secretKey: Schema.String,
  apiKey: Schema.String,
  chatKey: Schema.String
})
export type StandaloneConfig = typeof StandaloneConfig.Type

export const STANDALONE_CONFIG_FILE = "runner.json"

export const readStandaloneConfig = (dataDir: string): StandaloneConfig =>
  Schema.decodeUnknownSync(StandaloneConfig)(
    JSON.parse(readFileSync(join(dataDir, STANDALONE_CONFIG_FILE), "utf8"))
  )

export interface CloudEndpoints {
  readonly api: string
  readonly realtime: string
}

const origin = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined
  } catch {
    return undefined
  }
}

export const discoverEndpoints = async (
  serverUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<CloudEndpoints> => {
  const base = serverUrl.replace(/\/+$/, "")
  try {
    const response = await fetchImpl(`${base}/.well-known/codevisor`)
    if (!response.ok) return { api: base, realtime: base }
    const advertised: unknown = Reflect.get(Object(await response.json()), "endpoints")
    const api = origin(Reflect.get(Object(advertised), "api"))
    const realtime = origin(Reflect.get(Object(advertised), "realtime"))
    if (api !== undefined && realtime !== undefined) return { api, realtime }
  } catch {
    return { api: base, realtime: base }
  }
  return { api: base, realtime: base }
}
