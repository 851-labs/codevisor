import { isDeepStrictEqual } from "node:util"

import { builtInHarness } from "./built-in-harness.mjs"
import { publicText } from "./question-fields.mjs"
import { validId } from "./records.mjs"
import { harness } from "./settings-harness-catalog.mjs"

const pageSize = 200
const multiple = new Set(["codex", "claude-code", "muse-code", "antigravity", "opencode"])
const statuses = new Map([
  ["checking", "Checking sign-in…"],
  ["authenticated", "Signed in"],
  ["unauthenticated", "Not signed in"],
  ["expired", "Sign-in expired"],
  ["notRequired", "Sign-in not required"],
  ["unavailable", "Sign-in unavailable"],
  ["error", "Couldn’t check sign-in"]
])

export function canSwitchHarness(id) {
  return multiple.has(id)
}

export function localProfile(id) {
  return validId(id) && !/^shared-/i.test(id) && id.toLowerCase() !== "default"
}

export async function harnessAccounts({ get, write, info, refresh, id, title, back, providers }) {
  if (!builtInHarness(id) || typeof write !== "function")
    throw new Error("Account management is unavailable.")
  const server = { id: info?.id, machineId: info?.machineId, version: info?.version }
  const base = "harnesses/" + encodeURIComponent(id) + "/accounts"
  let revision = 0
  let busy = false

  function verify(current) {
    const local = current?.kind === "local" && validId(server.id) && validId(server.machineId)
    const same = local && current.id === server.id && current.machineId === server.machineId
    if (!same || current.version !== server.version) throw new Error("The local server changed.")
  }

  async function load() {
    try {
      verify(info)
      verify(await get("info"))
      const catalog = await get("harnesses?include=lifecycle")
      const target = localHarness(catalog, id, title)
      const accounts = roster(await get(base), id)
      verifyOwnership(catalog, id, accounts)
      verify(info)
      return { target, accounts }
    } catch {
      throw new Error("Couldn’t verify accounts on this machine. Reopen Harnesses.")
    }
  }

  function once(operation) {
    const expected = revision
    return async (values) => {
      if (busy || expected !== revision) throw new Error("Reopen Accounts before continuing.")
      busy = true
      revision++
      try {
        return await operation(values)
      } finally {
        busy = false
      }
    }
  }

  async function recheck(state) {
    if (!isDeepStrictEqual(await load(), state))
      throw new Error("Accounts changed. Refresh and try again.")
  }

  async function send(state, method, suffix, body, status, check) {
    await recheck(state)
    verify(info)
    let receipt
    let latest
    try {
      receipt = await write(method, base + suffix, body, status)
    } finally {
      refresh()
      latest = await load()
    }
    if (!isDeepStrictEqual(latest.target, state.target)) throw new Error()
    check(receipt, latest.accounts)
    return latest
  }

  async function save(state, request, offset) {
    try {
      const latest = await apply(send, state, request)
      return render(latest, offset, request.note)
    } catch {
      throw new Error("Couldn’t confirm the change. Refresh Accounts before retrying.")
    }
  }

  function render(state, offset = 0, note) {
    const open = async (index) => render(await load(), index)
    const reload = () => open(offset)
    const submit = (request) => save(state, request, offset)
    const change = (request) => once(() => submit(request))
    const edit = (item) => profileForm(client, state.accounts, item)
    const showProviders = async (accountId) => {
      await recheck(state)
      try {
        return await providers({
          get,
          write,
          info,
          refresh,
          id,
          title,
          back: once(reload),
          accountId
        })
      } catch {
        throw new Error("Couldn’t open providers. Refresh Accounts and try again.")
      }
    }
    const client = { once, change, edit, reload, open, back, submit, refresh }
    if (id === "opencode" && typeof providers === "function") client.providers = showProviders
    return accountsPage(client, state, offset, note)
  }

  return render(await load())
}

function localHarness(items, id, title) {
  const matches = items.filter((item) => item.id.toLowerCase() === id)
  if (matches.length !== 1 || matches[0].id !== id) throw new Error()
  const [raw] = matches
  const h = harness(raw)
  if (!h.mutable || !h.ready || h.name !== title || !publicText(title) || sensitive.test(title))
    throw new Error()
  if (typeof raw.auth?.supportsMultipleAccounts !== "boolean") throw new Error()
  return {
    id,
    title,
    phase: h.phase,
    launch: h.launch,
    path: h.path,
    version: h.version,
    wanted: h.wanted,
    installed: h.installed,
    multiple: canSwitchHarness(id) && raw.auth.supportsMultipleAccounts
  }
}

function verifyOwnership(catalog, id, accounts) {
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

function account(row, harnessId) {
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

function roster(rows, id) {
  const accounts = rows.map((row) => account(row, id))
  const ids = new Set(accounts.map((item) => item.id.toLowerCase()))
  if (accounts.length !== ids.size || accounts.filter((item) => item.isActive).length > 1)
    throw new Error()
  if (accounts.filter((item) => item.profileKind === "default").length > 1) throw new Error()
  return accounts
}

function accountsPage(client, state, start, note) {
  const { target, accounts } = state
  const profiles = target.id === "opencode"
  const items = displayItems(accounts, profiles)
  const offset = start < items.length ? start : 0
  const rows = items
    .slice(offset, offset + pageSize)
    .map((item) => accountRow(client, target, item))
  if (!rows.length) rows.push({ title: profiles ? "No profiles" : "No accounts" })

  const actions = [
    {
      title: "Refresh",
      run: client.once(() => {
        client.refresh()
        return client.reload()
      })
    }
  ]
  if (profiles && target.multiple)
    actions.push({ title: "New Profile…", run: client.once(() => client.edit()) })
  if (offset + pageSize < items.length)
    actions.push({ title: "More", run: client.once(() => client.open(offset + pageSize)) })
  const back = offset ? () => client.open(offset - pageSize) : client.back
  return {
    title: target.title + " Accounts",
    groups: [{ title: profiles ? "Profiles" : "This machine", rows }],
    actions,
    back: client.once(back),
    note
  }
}

function accountRow(client, target, item) {
  const { row, title, email } = item
  const actions = []
  const shared = /^shared-/i.test(row.id)
  const detail = [email, statuses.get(row.authState), shared && "Shared"]
    .filter(Boolean)
    .join(" · ")
  if (client.providers)
    actions.push({ title: "Providers", run: client.once(() => client.providers(row.id)) })
  if (target.multiple && !row.isActive && selectable(target.id, row))
    actions.push(activation(client, item))
  if (
    target.id === "opencode" &&
    target.multiple &&
    row.profileKind === "managed" &&
    localProfile(row.id)
  )
    actions.push(...profileActions(client, item, actions.length))
  return { title, detail, value: row.isActive ? "Active" : "Inactive", actions }
}

function selectable(id, row) {
  return satisfied(row) || (id === "opencode" && row.authState === "unauthenticated")
}

function satisfied(row) {
  return row.authState === "authenticated" || row.authState === "notRequired"
}

function activation(client, { row, title, email }) {
  const name = [title, email].filter(Boolean).join(" · ")
  let warning = "This may switch existing chats to this account."
  if (/^shared-/i.test(row.id)) warning += " The selection may sync to other machines."
  return {
    title: "Use",
    confirm: `Use “${name}” on this machine? ${warning}`,
    change: client.change({ kind: "activate", row, note: "Active account updated." })
  }
}

function profileActions(client, item, count) {
  const { row, title } = item
  function options() {
    const warning = row.isActive ? " This clears the active selection." : ""
    return [
      { title: "Rename…", run: client.once(() => client.edit(item)) },
      {
        title: "Remove",
        destructive: true,
        confirm: `Permanently remove “${title}” and its provider credentials from this machine?${warning}`,
        change: client.change({ kind: "remove", row, note: "Profile removed." })
      }
    ]
  }
  if (count < 2) return options()
  function run() {
    return {
      title,
      back: client.once(client.reload),
      actions: options(),
      groups: [{ title: "Profile", rows: [{ title }] }]
    }
  }
  return [{ title: "Manage…", run: client.once(run) }]
}

function emptyDefault(row) {
  return (
    row.profileKind === "default" &&
    row.authState === "unauthenticated" &&
    row.email === undefined &&
    row.organizationId === undefined &&
    !row.canLogout
  )
}

function displayItems(accounts, profiles) {
  const items = []
  const ids = identifiers(accounts)
  let managed = 0
  for (const row of accounts) {
    if (!profiles && emptyDefault(row)) continue
    if (row.profileKind === "managed") managed++
    const label = safeName(row.label, ids)
    if (profiles) {
      let name = label
      if (row.profileKind === "default") name = "Default Profile"
      else if (!name || reservedProfile(name)) name = "Profile " + managed
      items.push({ row, name })
      continue
    }
    const address = safeEmail(row.email, ids) || safeEmail(row.label, ids)
    let name = label
    if (!name || /^Account [a-f0-9]{6}$/i.test(name))
      name = address || "Account " + (items.length + 1)
    items.push({ row, name, email: address === name ? "" : address })
  }
  const counts = new Map()
  for (const item of items) {
    const key = folded(item.name)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return items.map((item, index) => ({
    ...item,
    title: counts.get(folded(item.name)) > 1 ? item.name + " · " + (index + 1) : item.name
  }))
}

function folded(value) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ")
}

function identifiers(accounts) {
  return new Set(accounts.flatMap((row) => [row.id, row.organizationId]))
}

function reservedProfile(name) {
  return folded(name) === "default profile" || name.startsWith("OpenCode profile ")
}

const sensitive =
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza|eyJ)[\w-]+|[\w-]{32,}|\b(?:authorization|oauth|jwt|auth|header|x-api-key|basic|exception|error)\b/i

function safeEmail(value, ids) {
  if (ids.has(value) || !publicText(value) || value.length > 254 || sensitive.test(value)) return ""
  if (!/^[a-z0-9_+'-]+(?:\.[a-z0-9_+'-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)) return ""
  return value
}

function safeName(value, ids) {
  const name = value.trim()
  if (!name || name.length > 120 || !publicText(value)) return ""
  const normalized = name.normalize("NFKC")
  if (
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.,'’()+&–—-]*$/u.test(normalized) ||
    sensitive.test(normalized)
  )
    return ""
  if (ids.has(normalized)) return ""
  return name
}

function profileForm(client, accounts, item) {
  const items = displayItems(accounts, true)
  const used = new Set(items.flatMap(({ name, row }) => [folded(name), folded(row.label.trim())]))
  let number = accounts.filter((row) => row.profileKind === "managed").length + 1
  while (used.has("profile " + number)) number++
  const value = item?.name ?? "Profile " + number
  const change = client.once(async (fields) => {
    const label = typeof fields?.label === "string" ? fields.label.trim() : ""
    if (
      !safeName(label, identifiers(accounts)) ||
      reservedProfile(label) ||
      used.has(folded(label))
    )
      throw new Error("Choose a different, unique profile name.")
    if (item)
      return client.submit({ kind: "rename", row: item.row, label, note: "Profile renamed." })
    return client.submit({ kind: "create", label, note: "Profile added and selected." })
  })
  const confirm = item
    ? `Rename “${item.title}” on this machine?`
    : "Add and use this profile on this machine? This may switch existing chats to this profile."
  return {
    title: item ? "Rename Profile" : "New Profile",
    back: client.once(client.reload),
    fields: [{ key: "label", title: "Name", value, required: true }],
    actions: [{ title: item ? "Rename" : "Add", confirm, change }]
  }
}

async function apply(send, state, request) {
  const { kind, row, label } = request
  if (kind === "create") return createProfile(send, state, label)
  if (kind === "activate") return activate(send, state, row)
  const path = "/" + encodeURIComponent(row.id)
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

async function createProfile(send, state, label) {
  let created
  const next = await send(state, "POST", "", { label }, 201, (receipt, latest) => {
    created = account(receipt, "opencode")
    if (
      created.profileKind !== "managed" ||
      !localProfile(created.id) ||
      created.label !== label ||
      !selectable("opencode", created)
    )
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

function checkRoster(expected, latest) {
  const accounts = new Map(latest.map((row) => [row.id, row]))
  if (expected.length !== accounts.size) throw new Error()
  for (const row of expected) {
    if (!isDeepStrictEqual(accounts.get(row.id), row)) throw new Error()
  }
}
