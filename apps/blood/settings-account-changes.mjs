import { isDeepStrictEqual } from "node:util"

import {
  account,
  changedAccount,
  checkRoster,
  managed,
  roster,
  satisfied,
  selectable
} from "./settings-account-roster.mjs"

export async function applyAccountChange(send, state, request) {
  const { kind, row, label } = request
  if (kind === "create") return createProfile(send, state, label)
  if (kind === "activate") return activate(send, state, row)
  const path = "/" + encodeURIComponent(row.id)
  if (kind === "logout")
    return send(state, "POST", path + "/logout", {}, 200, (receipt, latest) => {
      const next = changedAccount(state, row, latest)
      if (next.authState !== "unauthenticated" || next.canLogout) throw new Error()
      if (!isDeepStrictEqual(account(receipt, state.target.id), next)) throw new Error()
    })
  if (kind === "rename") {
    const renamed = { ...row, label }
    return send(state, "PATCH", path, { label }, 200, (receipt, latest) => {
      if (!isDeepStrictEqual(account(receipt, "opencode"), renamed)) throw new Error()
      checkRoster(
        state.accounts.map((item) => (item === row ? renamed : item)),
        latest
      )
    })
  }
  if (kind !== "remove") throw new Error()
  return send(state, "DELETE", path, undefined, 204, (receipt, latest) => {
    if (receipt !== undefined) throw new Error()
    checkRoster(
      state.accounts.filter((item) => item !== row),
      latest
    )
  })
}

export async function addAccount(send, state) {
  let created
  const latest = await send(state, "POST", "", {}, 201, (receipt, accounts) => {
    created = account(receipt, state.target.id)
    if (
      !managed(created) ||
      !created.canLogin ||
      created.canLogout ||
      created.authState !== "unauthenticated"
    )
      throw new Error()
    if (created.email || created.authMethod || created.organizationId) throw new Error()
    if (state.accounts.some((row) => row.id.toLowerCase() === created.id.toLowerCase()))
      throw new Error()
    checkRoster([...state.accounts, created], accounts)
  })
  return { latest, created }
}

async function createProfile(send, state, label) {
  let created
  const next = await send(state, "POST", "", { label }, 201, (receipt, latest) => {
    created = account(receipt, "opencode")
    if (!managed(created) || created.label !== label || !selectable("opencode", created))
      throw new Error()
    if (state.accounts.some((row) => row.id.toLowerCase() === created.id.toLowerCase()))
      throw new Error()
    checkRoster([...state.accounts, created], latest)
  })
  if (created.isActive) return next
  return activate(send, next, created)
}

function activate(send, state, selected) {
  const path = "/" + encodeURIComponent(selected.id) + "/activate"
  return send(state, "POST", path, {}, 200, (receipt, latest) => {
    const saved = roster(receipt, state.target.id)
    const active = saved.find((row) => row.isActive)
    if (active?.id !== selected.id || !satisfied(active)) throw new Error()
    const expected = state.accounts.map((row) => {
      if (row.id !== selected.id) return { ...row, isActive: false }
      return {
        ...row,
        isActive: true,
        authState: active.authState,
        authMethod: active.authMethod,
        canLogin: active.canLogin,
        canLogout: active.canLogout
      }
    })
    checkRoster(expected, saved)
    checkRoster(saved, latest)
  })
}
