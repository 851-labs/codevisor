import { hash } from "node:crypto"

import { isProfileRecord } from "./local-profile.mjs"
import { validId } from "./records.mjs"

const path = "@selection"
const rejected = { route: path, ok: false }
const blank = { bots: false, workspace: "", tab: "", archived: false, bot: "" }

export function sidebarMemory({ storage, mode, info, routes, bots }, rows, retired) {
  if (
    !["interactive", "read-only"].includes(mode) ||
    info?.kind !== "local" ||
    !validId(info?.id) ||
    !validId(info?.machineId)
  )
    return undefined
  const scope = stamp([mode, info.id, info.machineId])
  let read, stored
  try {
    read = storage("sidebar-selection")
    stored = value(read().profile, scope)
  } catch {
    return undefined
  }

  const initial = stored.workspace
    ? recover(index(rows, routes, retired, info), stored)
    : { ...blank, bots: stored.bots }
  const entry = (id) => botStamp(bots.owner(id), info)

  function offer(reply) {
    if (!stored.bot || !reply.ok || reply.route !== "@bots" || !Array.isArray(reply.bots)) return
    const matches = reply.bots.filter(
      (row) => !row.archived && validId(row.id) && entry(row.id) === stored.bot
    )
    if (matches.length !== 1 || occurrences(reply.bots).get(matches[0].id.toLowerCase()) !== 1)
      return
    reply.selected_bot = matches[0].id
  }

  function change(line) {
    try {
      if (typeof line !== "string" || !line.startsWith(path + ":") || line.length > 2048)
        return rejected
      const choice = JSON.parse(line.slice(path.length + 1))
      if (!validChoice(choice)) return rejected
      const { profile, save } = read()
      const previous = value(profile, scope)
      const next = { ...previous, bots: choice.bots }
      if (choice.bots) {
        if (choice.workspace || choice.tab || choice.archived) return rejected
        if (choice.bot) {
          const bot = entry(choice.bot)
          if (!bot) return rejected
          next.bot = bot
        }
      } else if (choice.bot) return rejected
      else if (!choice.workspace) {
        if (choice.archived || choice.tab) return rejected
        Object.assign(next, { workspace: "", tab: "", archived: false })
      } else {
        const { workspace, tab, archived } = choice
        const fresh = index(rows, routes, retired, info, workspace)
        const row = fresh.get(workspace)
        if (row?.archived !== archived) return rejected
        const selected = row.tabs.get(tab)
        if (!selected) return rejected
        Object.assign(next, { workspace: row.key, tab: selected, archived })
      }
      profile[scope] = next
      save()
      stored = next
      return { route: path, ok: true }
    } catch {
      return rejected
    }
  }

  return { initial, change, offer }
}

function stamp(fields) {
  return hash("sha256", JSON.stringify(fields))
}

function validChoice(item) {
  return (
    isProfileRecord(item) &&
    Object.keys(item).length === 5 &&
    typeof item.bots === "boolean" &&
    typeof item.archived === "boolean" &&
    ["tab", "workspace", "bot"].every((key) => typeof item[key] === "string")
  )
}

function value(profile, scope) {
  if (!isProfileRecord(profile)) throw new Error("Invalid sidebar history")
  const digest = /^[a-f0-9]{64}$/
  for (const [key, item] of Object.entries(profile)) {
    if (
      !digest.test(key) ||
      !validChoice(item) ||
      [item.workspace, item.tab, item.bot].some((id) => id !== "" && !digest.test(id)) ||
      (!item.workspace && (item.archived || item.tab))
    )
      throw new Error("Invalid sidebar history")
  }
  return profile[scope] ?? blank
}

function occurrences(rows) {
  const owners = new Map()
  for (const row of rows) {
    if (typeof row?.id !== "string") continue
    const lower = row.id.toLowerCase()
    owners.set(lower, (owners.get(lower) ?? 0) + 1)
  }
  return owners
}

function index(rows, routes, retired, info, selected) {
  const result = new Map()
  const owners = occurrences(rows)
  for (const row of rows) {
    if (selected && row?.id !== selected) continue
    if (!validId(row?.id) || owners.get(row.id.toLowerCase()) !== 1) continue
    const archived = row.archived === true
    const candidates = [row.home, ...row.tabs].filter(Boolean)
    const counts = occurrences(candidates)
    const tabs = new Map()
    let key
    for (const tab of candidates) {
      if (!supported(tab, archived) || counts.get(tab.id.toLowerCase()) !== 1) continue
      const route = (archived ? retired : routes).get(tab.id)
      if (route?.workspaceId !== row.id || route.id !== tab.id) continue
      if (archived) {
        if (!route.key) continue
        key ??= stamp(["archive", row.id, route.key])
        tabs.set(tab.id, stamp(["archived", route.key]))
      } else {
        const identity = codeIdentity(route, info)
        if (!identity) continue
        if (key && key !== identity.workspace) {
          key = undefined
          break
        }
        key = identity.workspace
        tabs.set(tab.id, identity.tab)
      }
    }
    if (key && (!row.home || tabs.has(row.home.id)))
      result.set(row.id, { key, tabs, archived, home: row.home?.id })
  }
  return result
}

function supported(tab, archived) {
  if (
    !tab?.id ||
    typeof tab.id !== "string" ||
    tab.temporary ||
    tab.preview ||
    tab.raster ||
    tab.unsupported
  )
    return false
  if (archived) return tab.id.startsWith("archive:") && validId(tab.id.slice(8))
  if (tab.kind === "file") return tab.id.startsWith("file:") && validId(tab.id.slice(5))
  return (!tab.kind || tab.kind === "chat") && validId(tab.id)
}

function codeIdentity(route, info) {
  if (
    !route ||
    route.serverId !== info.id ||
    route.archived ||
    !validId(route.projectId) ||
    !validId(route.workspaceId) ||
    !route.workspaceCreated ||
    !route.createdAt ||
    !validId(route.pane)
  )
    return undefined
  const workspace = stamp(["workspace", route.projectId, route.workspaceId, route.workspaceCreated])
  const tab = stamp([
    workspace,
    route.id,
    route.createdAt,
    route.pane,
    route.paneCreated,
    route.checkout,
    route.checkoutCreated,
    route.root,
    route.path
  ])
  return { workspace, tab }
}

function botStamp(owner, info) {
  if (
    !owner ||
    owner.server !== info.id ||
    owner.machine !== info.machineId ||
    owner.state !== "active"
  )
    return undefined
  const {
    id,
    botCreated,
    project,
    projectCreated,
    workspace,
    workspaceCreated,
    session,
    sessionCreated
  } = owner
  if (
    ![id, project, workspace, session].every(validId) ||
    ![botCreated, projectCreated, workspaceCreated, sessionCreated].every(
      (x) => typeof x === "string" && x
    )
  )
    return undefined
  return stamp([
    id,
    botCreated,
    project,
    projectCreated,
    workspace,
    workspaceCreated,
    session,
    sessionCreated
  ])
}

function recover(choices, saved) {
  const result = { ...blank, bots: saved.bots }
  for (const [id, row] of choices) {
    if (row.archived !== saved.archived || row.key !== saved.workspace) continue
    const found = Array.from(row.tabs).find(([, token]) => token === saved.tab)
    const tab = found?.[0] ?? row.home
    if (!tab) return result
    return { ...result, workspace: id, archived: row.archived, tab }
  }
  return result
}
