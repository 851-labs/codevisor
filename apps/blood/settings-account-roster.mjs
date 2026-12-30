import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"

export const statuses = new Map([
  ["checking", "Checking sign-in…"],
  ["authenticated", "Signed in"],
  ["unauthenticated", "Not signed in"],
  ["expired", "Sign-in expired"],
  ["notRequired", "Sign-in not required"],
  ["unavailable", "Sign-in unavailable"],
  ["error", "Couldn’t check sign-in"]
])

export function localProfile(id) {
  return validId(id) && !/^shared-/i.test(id) && id.toLowerCase() !== "default"
}

export function satisfied(row) {
  return row.authState === "authenticated" || row.authState === "notRequired"
}

export function selectable(id, row) {
  return satisfied(row) || (id === "opencode" && row.authState === "unauthenticated")
}

export function verifyOwnership(catalog, id, accounts) {
  const byId = new Map(accounts.map((row) => [row.id.toLowerCase(), row]))
  const seen = new Set()
  for (const item of catalog) {
    for (const entry of item.auth?.accounts ?? []) {
      const row = byId.get(entry.id.toLowerCase())
      if (!row) continue
      if (item.id !== id || entry.harnessId !== id || seen.has(row.id)) throw new Error()
      if (entry.id !== row.id || entry.profileKind !== row.profileKind) throw new Error()
      seen.add(row.id)
    }
  }
}

export function verifiedReport(report, id, accounts) {
  if (!Array.isArray(report.accounts)) return false
  try {
    const listed = roster(report.accounts, id)
    checkRoster(listed, accounts)
    const active = listed.find((row) => row.isActive) ?? listed[0]
    return report.activeAccountId === undefined || report.activeAccountId === active?.id
  } catch {
    return false
  }
}

export function managed(row) {
  return row.profileKind === "managed" && localProfile(row.id)
}

export function changedAccount(state, row, latest, allowSelection = false) {
  const next = latest.find((entry) => entry.id === row.id)
  if (!next || next.profileKind !== row.profileKind) throw new Error()
  const selected = allowSelection && satisfied(next) && next.isActive
  if (row.isActive !== next.isActive && !selected) throw new Error()
  const expected = state.accounts.map((entry) => {
    if (entry.id === row.id) return next
    if (selected) return { ...entry, isActive: false }
    return entry
  })
  checkRoster(expected, latest)
  return next
}

export function account(row, harnessId) {
  const {
    id,
    profileKind,
    label,
    email,
    organizationId,
    authMethod,
    authState,
    isActive,
    canLogin,
    canLogout
  } = row
  if (!validId(id) || row.harnessId !== harnessId || !statuses.has(authState)) throw new Error()
  if (!["managed", "default"].includes(profileKind) || typeof label !== "string") throw new Error()
  if (profileKind === "managed" && id.toLowerCase() === "default") throw new Error()
  if (![isActive, canLogin, canLogout].every((flag) => typeof flag === "boolean")) throw new Error()
  if (
    ![email, organizationId, authMethod].every(
      (value) => value === undefined || typeof value === "string"
    )
  )
    throw new Error()
  return {
    id,
    profileKind,
    label,
    email,
    organizationId,
    authMethod,
    authState,
    isActive,
    canLogin,
    canLogout
  }
}

export function roster(rows, id) {
  const accounts = rows.map((row) => account(row, id))
  const ids = new Set(accounts.map((item) => item.id.toLowerCase()))
  if (accounts.length !== ids.size || accounts.filter((item) => item.isActive).length > 1)
    throw new Error()
  if (accounts.filter((item) => item.profileKind === "default").length > 1) throw new Error()
  return accounts
}

export function checkRoster(expected, latest) {
  const accounts = new Map(latest.map((row) => [row.id, row]))
  if (expected.length !== accounts.size) throw new Error()
  for (const row of expected) {
    if (!isDeepStrictEqual(accounts.get(row.id), row)) throw new Error()
  }
}
