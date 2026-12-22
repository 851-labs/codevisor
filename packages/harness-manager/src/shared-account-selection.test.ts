import { expect, it } from "vitest"

import { selectedSharedAccount, sharedAccountValue } from "./shared-account-selection.js"

const row = {
  id: "shared-account",
  harnessId: "codex" as const,
  label: "Work",
  createdAt: 1,
  credential: { id: "credential-id-0001", key: "a".repeat(43) }
}

it("rejects malformed shared accounts and credentials", () => {
  for (const value of [
    null,
    "x",
    {},
    { ...row, id: "../bad" },
    { ...row, harnessId: "other" },
    { ...row, label: 3 },
    { ...row, createdAt: NaN },
    ...[
      null,
      {},
      { id: "x", key: "x" },
      { id: row.credential.id, key: 1 },
      { id: row.credential.id, key: "x" }
    ].map((credential) => ({ ...row, credential })),
    { ...row, subject: 5 }
  ])
    expect(sharedAccountValue(value)).toBeUndefined()
  expect(sharedAccountValue(row)).toEqual(row)
})

it("breaks automatic selection ties consistently and never substitutes for a lost account", () => {
  const other = { ...row, id: "shared-other" }
  const accounts = [
    { key: other.id, value: other },
    { key: row.id, value: row },
    { key: "selected:codex", value: { id: other.id, automatic: true } }
  ]
  expect(selectedSharedAccount(accounts, "codex")?.id).toBe(row.id)
  expect(selectedSharedAccount(accounts.toReversed(), "codex")?.id).toBe(row.id)
  const removed = accounts.map((entry) => ({ ...entry, deleted: entry.key === row.id }))
  expect(selectedSharedAccount(removed, "codex", row.id)).toBeUndefined()
  expect(selectedSharedAccount(removed, "codex")?.id).toBe(other.id)
  expect(selectedSharedAccount(accounts, "claude-code", other.id)).toBeUndefined()
})
