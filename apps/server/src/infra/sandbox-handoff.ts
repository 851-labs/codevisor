import { isCloudHostedSandboxProvider } from "@codevisor/api"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import type { SandboxSettings, SandboxSettingsChange } from "./sandbox-settings.js"
import { awaitingHandoff, type SandboxRecordStore } from "./sandbox-store.js"

export interface SandboxHandoffDeps {
  readonly settings: Pick<
    SandboxSettings,
    "accounts" | "profiles" | "removeAccount" | "removeProfile"
  >
  readonly records: SandboxRecordStore
  readonly cloud: Pick<CloudSandboxClient, "request">
}

export interface SandboxHandoff {
  readonly sandboxes: number
  readonly changes: ReadonlyArray<SandboxSettingsChange>
}

export const handOffCloudSandboxes = async (deps: SandboxHandoffDeps): Promise<SandboxHandoff> => {
  const accounts = (await deps.settings.accounts()).filter((account) =>
    isCloudHostedSandboxProvider(account.provider)
  )
  const profiles = (await deps.settings.profiles()).filter((profile) =>
    isCloudHostedSandboxProvider(profile.provider)
  )
  const sandboxes = await awaitingHandoff(deps.records)
  if (accounts.length + profiles.length + sandboxes.length === 0) {
    return { sandboxes: 0, changes: [] }
  }
  await deps.cloud.request("POST", "/api/sandboxes/import", { accounts, profiles, sandboxes })
  for (const sandbox of sandboxes) await deps.records.remove(sandbox.id)
  const changes: SandboxSettingsChange[] = []
  for (const profile of profiles) changes.push(await deps.settings.removeProfile(profile.id))
  for (const account of accounts) changes.push(await deps.settings.removeAccount(account.id))
  return { sandboxes: sandboxes.length, changes }
}
