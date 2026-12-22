import { SHARED_ACCOUNTS_NAMESPACE } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import {
  selectedSharedAccount,
  sharedAccounts,
  sharedAccountValue,
  sharedOAuthIdentity,
  type SharedHarnessAccount,
  type SharedCredentialReference,
  type SharedTokenBundle
} from "@codevisor/harness-manager"
import { latestSyncTimestamp, nextSyncTimestamp, type SyncEntryRecord } from "@codevisor/sync"
import { Effect } from "effect"

import { CLAUDE_AGENT_LINK_PREFIX } from "./shared-claude-agent-links.js"

export { SHARED_ACCOUNTS_NAMESPACE }

export { sharedHarness, type SharedHarnessAccount } from "@codevisor/harness-manager"

export const sharedAccountLabel = (bundle: SharedTokenBundle, chosen?: string): string => {
  if (chosen && chosen !== "New Account" && !/^Account [0-9a-f]{6}$/.test(chosen)) return chosen
  if (bundle.email) return bundle.email
  if (bundle.harnessId === "antigravity" && bundle.authMethod === "apiKey")
    return `Gemini API key ••••${bundle.accessToken.slice(-4)}`
  return (
    ({ codex: "ChatGPT", "muse-code": "Meta", antigravity: "Google" } as Record<string, string>)[
      bundle.harnessId
    ] ?? "Claude"
  )
}

export const sharedAccountFor = (
  bundle: SharedTokenBundle,
  credential: SharedCredentialReference,
  previous: SharedHarnessAccount | undefined,
  serverId: string,
  label?: string
): SharedHarnessAccount => {
  const harnessId = bundle.harnessId
  if (harnessId === "mcp" || harnessId === "plugin")
    throw new Error("A plugin sign-in is not a harness account")
  return {
    id: sharedOAuthIdentity(bundle),
    harnessId,
    label: previous?.label ?? sharedAccountLabel(bundle, label),
    subject: bundle.subject,
    ...(bundle.email ? { email: bundle.email } : {}),
    ...(bundle.organizationId ? { organizationId: bundle.organizationId } : {}),
    createdAt: previous?.createdAt ?? Date.now(),
    credential,
    ...(bundle.ownership === "external"
      ? { sourceMachineId: serverId, sourceExpiresAt: bundle.expiresAt }
      : {})
  }
}

export const harnessesSignedInBy = (
  entries: ReadonlyArray<Pick<SyncEntryRecord, "key" | "value">>
): ReadonlyArray<string> => {
  const harnesses = new Set<string>()
  for (const { key, value } of entries) {
    if (key.startsWith("provider:")) {
      try {
        const parsed: unknown = JSON.parse(key.slice("provider:".length))
        const harness: unknown = Array.isArray(parsed) ? parsed[0] : undefined
        if (typeof harness === "string") harnesses.add(harness)
      } catch {}
    } else if (key.startsWith(CLAUDE_AGENT_LINK_PREFIX)) {
      harnesses.add("opencode")
    } else if (key.startsWith("selected:")) {
      harnesses.add(key.slice("selected:".length))
    } else if (key.startsWith("shared-")) {
      const harness = sharedAccountValue(value)?.harnessId
      if (harness !== undefined) harnesses.add(harness)
    }
  }
  return [...harnesses]
}

export const makeSharedAccountStore = (db: CodevisorDatabaseService, serverId: string) => {
  const listeners = new Set<(entries: ReadonlyArray<SyncEntryRecord>) => void>()
  const entries = () => Effect.runPromise(db.getSyncEntries(SHARED_ACCOUNTS_NAMESPACE))
  const write = async (key: string, value: unknown, deleted = false) => {
    const previous = await entries()
    const current = previous.find((entry) => entry.key === key)
    if (
      current &&
      (current.deleted === true) === deleted &&
      JSON.stringify(current.value) === JSON.stringify(value)
    )
      return
    const entry = {
      key,
      value,
      deleted,
      timestamp: nextSyncTimestamp(serverId, latestSyncTimestamp(previous), Date.now())
    }
    await Effect.runPromise(db.mergeSyncEntries(SHARED_ACCOUNTS_NAMESPACE, [entry]))
    for (const listener of listeners) listener([entry])
  }
  const accounts = async () => sharedAccounts(await entries())
  return {
    accounts,
    entries,
    writeProvider: write,
    get: async (id: string) => (await accounts()).find((account) => account.id === id),
    save: (account: SharedHarnessAccount) => write(account.id, account),
    remove: (id: string) => write(id, null, true),
    selected: async (harnessId: string) => selectedSharedAccount(await entries(), harnessId)?.id,
    select: (harnessId: string, id: string) =>
      write(`selected:${harnessId}`, { id, automatic: false }),
    subscribe: (listener: (entries: ReadonlyArray<SyncEntryRecord>) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

export type SharedAccountStore = ReturnType<typeof makeSharedAccountStore>
