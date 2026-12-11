import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, it } from "vitest"

import { CLOUD_SANDBOX_NAMESPACES, MACHINE_ENVIRONMENT_NAMESPACES } from "./machine-environment.js"

const swiftSync = join(
  import.meta.dirname,
  "../../swift/CodevisorCore/Sources/CodevisorCore/Services/ConfigSync.swift"
)

const swiftConstants: Readonly<Record<string, string>> = {
  skillsNamespace: "codevisor-skills",
  "ClientPreferenceSync.namespace": "client-preferences",
  "FeatureFlagSync.namespace": "feature-flags",
  "CustomSectionStore.botNamespace": "bot-sections",
  "CustomSectionStore.workspaceNamespace": "workspace-sections",
  "VoiceSettingsModel.syncNamespace": "voice"
}

const appSyncedNamespaces = (): ReadonlyArray<string> => {
  const source = readFileSync(swiftSync, "utf8")
  const list = /static let namespaces = \[([\s\S]*?)\]/.exec(source)?.[1] ?? ""
  return list
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "")
    .map((item) => (item.startsWith('"') ? item.slice(1, -1) : (swiftConstants[item] ?? item)))
}

it("gives a sandbox exactly what the apps sync to every machine, apart from the cloud's own sandbox lists", () => {
  expect(new Set([...MACHINE_ENVIRONMENT_NAMESPACES, ...CLOUD_SANDBOX_NAMESPACES])).toEqual(
    new Set(appSyncedNamespaces())
  )
})
