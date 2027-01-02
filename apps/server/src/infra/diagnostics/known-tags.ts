import { harnessCatalog } from "@codevisor/agent-runtime"

import { featureFlagCatalog } from "../feature-flags.js"
import { flagTagPrefix } from "../telemetry/telemetry-settings.js"
import { knownErrorName } from "./known-words.js"
import { knownRoute } from "./route-tag.js"

const unknownValue = "other"

export const knownTags = (given: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(given).flatMap(([name, value]) => {
      const known = tags.get(name)
      return known === undefined ? [] : [[name, known(value)]]
    })
  )

const oneOf = (...words: ReadonlyArray<string>): ((value: string) => string) => {
  const known = new Set(words)
  return (value) => (known.has(value) ? value : unknownValue)
}

const matching =
  (pattern: RegExp) =>
  (value: string): string =>
    pattern.exec(value)?.[0] ?? unknownValue

const harnessIds = new Set(["unknown", ...harnessCatalog.map(({ id }) => id)])
const knownHarness = (id: string): string => (harnessIds.has(id) ? id : "custom")

const flagIds = featureFlagCatalog.map(({ id }) => id)
const knownFlags = (value: string): string => {
  const given = new Set(value.split(","))
  return flagIds.filter((id) => given.has(id)).join(",")
}

const origins = ["handshake", "uncaughtException", "unhandledRejection"]
const databaseOperation = matching(/^[a-z][A-Za-z]{2,60}$/)
const version = matching(/^(?:unknown|\d+\.\d+\.\d+(?:-[a-z]+(?:[.-][a-z\d]+)*)?)$/)

const tags: ReadonlyMap<string, (value: string) => string> = new Map([
  ["runtime", oneOf("server")],
  ["server_version", version],
  ["node_version", version],
  ["os", oneOf("darwin", "linux", "win32")],
  ["os_version", matching(/^\d+(?:\.\d+){0,2}/)],
  ["arch", oneOf("arm64", "x64")],
  ["update_channel", oneOf("alpha", "stable")],
  ["feature_flags", knownFlags],
  ...flagIds.map((id) => [`${flagTagPrefix}${id}`, oneOf("true")] as const),
  ["component", oneOf("http", "process", "runner", "runner-events", "turn")],
  ["route", knownRoute],
  ["operation", databaseOperation],
  ["sqlite_code", matching(/^SQLITE_[A-Z]+(?:_[A-Z]+){0,3}$/)],
  ["error_name", knownErrorName],
  ["harness_id", knownHarness],
  ["origin", oneOf(...origins)],
  ["stop_kind", oneOf("harnessFailed")],
  ["held_up", oneOf("every-chat", "the-start", "nothing")]
])
