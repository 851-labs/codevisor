import { isRecord } from "./json-values.js"
import {
  credentialPointer,
  type CredentialPointer,
  type SharedOAuthHarness
} from "./shared-credential-types.js"

interface AccountEntry {
  readonly key: string
  readonly value: unknown
  readonly deleted?: boolean | undefined
}

export interface SharedHarnessAccount {
  readonly id: string
  readonly harnessId: SharedOAuthHarness
  readonly label: string
  readonly subject?: string
  readonly email?: string
  readonly organizationId?: string
  readonly createdAt: number
  readonly credential?: CredentialPointer
  readonly sourceMachineId?: string
  readonly sourceExpiresAt?: number
}

export const sharedAccounts = (entries: ReadonlyArray<AccountEntry>): SharedHarnessAccount[] =>
  entries.flatMap(({ key, value, deleted }) => {
    if (deleted || !key.startsWith("shared-")) return []
    const account = sharedAccountValue(value)
    return account && account.id === key ? [account] : []
  })

export const selectedSharedAccount = (
  entries: ReadonlyArray<AccountEntry>,
  harnessId: string,
  pinnedId?: string
): SharedHarnessAccount | undefined => {
  const available = sharedAccounts(entries).filter(
    (account) => account.harnessId === harnessId && account.credential !== undefined
  )
  if (pinnedId !== undefined) return available.find((account) => account.id === pinnedId)
  const selection = entries.find(
    (entry) => !entry.deleted && entry.key === `selected:${harnessId}`
  )?.value
  if (isRecord(selection) && selection.automatic !== true) {
    const selected = available.find((account) => account.id === selection.id)
    if (selected) return selected
  }
  return available.toSorted((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0]
}

export const sharedHarness = (id: string): id is SharedOAuthHarness =>
  id === "claude-code" || id === "codex" || id === "muse-code" || id === "antigravity"

const isSharedAccount = (value: unknown): value is SharedHarnessAccount => {
  if (!isRecord(value)) return false
  const { id, harnessId, label, createdAt, credential } = value
  if (
    typeof id !== "string" ||
    !/^shared-[a-zA-Z0-9-]+$/.test(id) ||
    typeof harnessId !== "string" ||
    !sharedHarness(harnessId) ||
    typeof label !== "string" ||
    !Number.isFinite(createdAt)
  )
    return false
  if (credential !== undefined && credentialPointer(credential) === undefined) return false
  return [value.subject, value.email, value.organizationId, value.sourceMachineId].every(
    (optional) => optional === undefined || typeof optional === "string"
  )
}

export const sharedAccountValue = (value: unknown): SharedHarnessAccount | undefined =>
  isSharedAccount(value) ? value : undefined
