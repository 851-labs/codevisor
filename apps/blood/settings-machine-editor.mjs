import { isDeepStrictEqual } from "node:util"

import { identifier } from "./question-fields.mjs"
import { validId } from "./records.mjs"

const icons = new Map([
  ["laptopcomputer", "MacBook"],
  ["desktopcomputer", "iMac"],
  ["macmini", "Mac mini"],
  ["macstudio", "Mac Studio"],
  ["macpro.gen3", "Mac Pro"],
  ["pc", "PC"],
  ["server.rack", "Server"],
  ["externaldrive.connected.to.line.below", "Network Storage"],
  ["cpu", "Chip"],
  ["cloud", "Cloud"],
  ["globe", "Globe"],
  ["terminal", "Terminal"],
  ["house", "Home"],
  ["building.2", "Office"],
  ["flask", "Lab"]
])

const title = "Edit Machine"
const nameLimit = 120
const unavailable =
  "Couldn’t verify this machine in Codevisor Cloud. Refresh Machines and try again."
const changed = "The account or machine changed. Refresh Machines and try again."
const unconfirmed = "Couldn’t confirm the changes in Codevisor Cloud. Refresh Machines to check."
const invalidName = "Enter a machine name of 1 to 120 characters on one line."

export function machineIcon(...candidates) {
  for (const icon of candidates) {
    if (icon === "cloud.fill") return "cloud"
    if (icons.has(icon)) return icon
  }
  return "desktopcomputer"
}

export async function editMachine({ machine, server, verifyLocal, cloud, refresh, back, reload }) {
  const issue = (note) => ({
    title,
    note,
    groups: [],
    back,
    actions: [{ title: "Refresh", run: reload }]
  })

  async function read() {
    const local = await verifyLocal()
    const account = await cloud("machines", {})
    return linkedMachine(account, server, machine, local)
  }

  let original
  try {
    original = await read()
  } catch {
    return issue(unavailable)
  }

  const { peer, userId } = original
  const location = machine.isCurrent ? "This Mac" : "Codevisor Cloud"

  async function save(changes) {
    try {
      const current = await read()
      if (!sameSelection(original, current)) return issue(changed)
      if (changes.name && !visibleName(changes.name, current.ids)) return issue(changed)
    } catch {
      return issue(changed)
    }

    const { deviceId } = peer
    const expected = { ...peer, ...changes }
    try {
      const result = await cloud("updateMachine", { userId, deviceId, changes })
      if (result?.ok !== true) return issue(unconfirmed)
      const account = await cloud("machines", {})
      const updated = linkedMachine(account, server, machine, original.local)
      if (!confirmed(original, updated, expected)) return issue(unconfirmed)
      refresh()
      return receipt(updated, location, reload)
    } catch {
      return issue(unconfirmed)
    }
  }

  return machineForm(original, location, save, back)
}

function receipt({ peer, shown }, location, reload) {
  const rows = [{ title: peer.name, detail: location, symbol: shown, value: icons.get(shown) }]
  return {
    title: "Machine Saved",
    groups: [{ title: "Codevisor Cloud", rows }],
    actions: [{ title: "Done", run: reload }],
    back: reload
  }
}

function machineForm({ peer, ids, shown }, location, save, back) {
  function form(name, symbol, note) {
    function choose(values) {
      if (!safeDraft(values.name, ids)) return form("", symbol, invalidName)
      const draft = () => form(values.name, symbol)
      return iconPicker(symbol, (picked) => form(values.name, picked), draft)
    }

    function review(values) {
      const next = trimmed(values.name)
      if (!safeDraft(next, ids)) return form("", symbol, invalidName)
      if (!next || next.length > nameLimit) return form(next, symbol, invalidName)
      const changes = {}
      if (next !== peer.name) changes.name = next
      if (symbol !== shown) changes.icon = symbol
      if (!Object.keys(changes).length) return form(next, symbol, "No changes to save.")

      const confirm = confirmation(peer.name, changes)
      const rows = [{ title: next, symbol, detail: location, value: icons.get(symbol) }]
      return {
        title: "Review Machine",
        groups: [{ title: "Machine", rows }],
        actions: [{ title: "Save", confirm, change: () => save(changes) }],
        back: () => form(next, symbol)
      }
    }

    const icon = {
      title: "Icon",
      symbol,
      value: icons.get(symbol),
      actions: [{ title: "Choose…", run: choose }]
    }
    return {
      title,
      note,
      groups: [{ title: location, rows: [icon] }],
      fields: [
        { key: "name", title: "Name", placeholder: "Machine name", value: name, required: true }
      ],
      actions: [
        { title: "Cancel", run: back },
        { title: "Review", run: review }
      ],
      back
    }
  }

  return form(peer.name, shown)
}

function iconPicker(selected, pick, back) {
  const rows = Array.from(icons, ([symbol, name]) => ({
    title: name,
    symbol,
    value: symbol === selected ? "Selected" : undefined,
    actions: [{ title: "Choose", run: () => pick(symbol) }]
  }))
  return { title: "Choose Icon", groups: [{ title: "Icon", rows }], back }
}

function confirmation(name, changes) {
  const icon = icons.get(changes.icon)
  if (!changes.name) return `Set the icon for “${name}” to ${icon} in Codevisor Cloud?`
  const suffix = icon ? ` and set its icon to ${icon}` : ""
  return `Rename “${name}” to “${changes.name}”${suffix} in Codevisor Cloud?`
}

function linkedMachine(account, server, machine, local) {
  if (!identifier(account?.userId) || !Array.isArray(account.machines) || account.ok === false)
    throw new Error(unavailable)
  const ids = new Set([...local.ids, server.machineId.toLowerCase(), account.userId.toLowerCase()])
  for (const id of local.ids) {
    if (id.startsWith("cloud:")) ids.add(id.slice(6))
  }
  const devices = new Set()
  const servers = new Set()
  let owner
  let target
  for (const entry of account.machines) {
    if (!validMachine(entry)) throw new Error(unavailable)
    const key = entry.serverId ?? `cloud:${entry.deviceId}`
    unique(devices, entry.deviceId)
    unique(servers, key)
    ids.add(entry.deviceId.toLowerCase())
    ids.add(key.toLowerCase())
    if (entry.deviceId === server.cloudDeviceId) {
      if (key !== server.id && local.ids.has(key.toLowerCase())) throw new Error(unavailable)
      owner = entry
    } else {
      if (key.toLowerCase() === server.id.toLowerCase()) throw new Error(unavailable)
      if (key === machine.id) target = entry
    }
  }

  if (machine.isCurrent) target = owner
  if (!owner || !target || !visibleName(target.name, ids)) throw new Error(unavailable)
  const { deviceId, serverId, name, icon, reportedIcon, os, online } = target
  return {
    userId: account.userId,
    ownerServerId: owner.serverId,
    peer: { deviceId, serverId, name, icon, reportedIcon, os, online },
    local,
    shown: machineIcon(icon, reportedIcon, machine.isCurrent ? local.icon : undefined),
    ids
  }
}

function validMachine(entry) {
  if (!validId(entry?.deviceId) || entry.ephemeral !== undefined) return false
  if (entry.serverId != null && !validId(entry.serverId)) return false
  if (typeof entry.online !== "boolean" || typeof entry.name !== "string") return false
  return ["icon", "reportedIcon", "os"].every(
    (key) => entry[key] === undefined || typeof entry[key] === "string"
  )
}

function unique(set, id) {
  const key = id.toLowerCase()
  if (set.has(key)) throw new Error(unavailable)
  set.add(key)
}

function trimmed(name) {
  if (typeof name !== "string") return ""
  return name.replace(/^[\s\u0085]+|[\s\u0085]+$/gu, "")
}

function visibleName(name, ids) {
  return Boolean(trimmed(name)) && name.length <= nameLimit && safeDraft(name, ids)
}

function safeDraft(name, ids) {
  if (typeof name !== "string" || !name.isWellFormed()) return false
  if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name)) return false
  const folded = name.normalize("NFKC").toLowerCase()
  if (ids.has(folded.trim())) return false
  return !folded.match(/[a-z0-9_-]+/g)?.some((part) => ids.has(part))
}

function sameSelection(original, current) {
  return (
    current.userId === original.userId &&
    current.ownerServerId === original.ownerServerId &&
    current.local.name === original.local.name &&
    current.local.icon === original.local.icon &&
    isDeepStrictEqual(current.peer, original.peer)
  )
}

function confirmed(original, updated, expected) {
  return (
    updated.userId === original.userId &&
    updated.ownerServerId === original.ownerServerId &&
    updated.peer.deviceId === expected.deviceId &&
    updated.peer.serverId === expected.serverId &&
    updated.peer.name === expected.name &&
    updated.peer.icon === expected.icon
  )
}
