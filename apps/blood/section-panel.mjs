import { hash, randomUUID } from "node:crypto"

import { validId } from "./records.mjs"
import { sectionPreferences } from "./section-preferences.mjs"
import { workspaceSections } from "./sections.mjs"
import { projectNavigation, workspaceKeys } from "./workspaces.mjs"

const route = "@section"
const rejected = Object.freeze({ route, ok: false })

function parse(line, revision) {
  if (typeof line !== "string" || line.length > 2048 || !line.startsWith(route + ":"))
    return undefined
  const value = JSON.parse(line.slice(route.length + 1))
  if (!value || Object.keys(value).length !== 5 || value.revision !== revision) return undefined
  const { action, title, key, workspace } = value
  if (![action, title, key, workspace].every((v) => typeof v === "string")) return undefined
  if (workspace && (!validId(workspace) || !["assign", "create"].includes(action))) return undefined
  if (action === "assign" && !workspace) return undefined
  if (action === "create" ? key : !key) return undefined
  if (action === "create" || action === "rename") {
    if (!title.trim() || title.trim().length > 128 || /[\p{Cc}\p{Cs}]/u.test(title))
      return undefined
  } else if (title !== "") return undefined
  return { action, key, workspace, title: title.trim() }
}

function edit(prefs, sections, { action, key, title }, member) {
  const keys = sections.map((item) => item.key)
  const index = keys.indexOf(key)
  if (action === "create") {
    if (keys.length >= 128) return undefined
    key = "section:local-" + randomUUID()
    prefs.created.push({ key, title })
  } else if (index < 0 && !(action === "assign" && key === "list")) return undefined

  if (member) {
    prefs.members = prefs.members.filter((item) => item.key !== member)
    prefs.members.push({ key: member, section: key })
  } else if (action === "rename") {
    const created = prefs.created.find((item) => item.key === key)
    if (created) created.title = title
    else {
      prefs.titles = prefs.titles.filter((item) => item.key !== key)
      prefs.titles.push({ key, title })
    }
  } else if (action === "up" || action === "down") {
    const next = index + (action === "up" ? -1 : 1)
    if (!keys[next]) return undefined
    keys[index] = keys[next]
    keys[next] = key
    prefs.order = keys
  } else if (action === "delete") {
    if (!prefs.created.some((item) => item.key === key)) prefs.removed.push(key)
    prefs.created = prefs.created.filter((item) => item.key !== key)
    prefs.titles = prefs.titles.filter((item) => item.key !== key)
    prefs.order = prefs.order.filter((id) => id !== key)
    for (const item of prefs.members) {
      if (item.section === key) item.section = "list"
    }
  } else if (action !== "create") return undefined
  return key
}

export function sectionPanel({ repo, info, navigation, view, sections, get }) {
  const scope = hash("sha256", JSON.stringify([info.id, info.machineId]))
  const store = sectionPreferences(repo, scope)
  const keys = workspaceKeys(info, navigation, view.workspaces)
  const listed = new Set(view.workspaces.map((row) => row.id))
  let prefs
  try {
    prefs = store.load()
    if (get) view.section_revision = prefs.revision
  } catch {
    view.section_error = true
  }

  function project(rows, listing) {
    const owners = listing ? workspaceKeys(info, listing, rows) : keys
    return workspaceSections(rows, sections, prefs, owners)
  }
  Object.assign(view, project(view.workspaces))

  function register(row, listing) {
    const owner = workspaceKeys(info, listing, [row]).get(row.id)
    if (owner) keys.set(row.id, owner)
    listed.add(row.id)
  }
  function remove(id) {
    keys.delete(id)
    listed.delete(id)
  }

  let busy = false
  async function change(line) {
    if (!get || !prefs || busy) return rejected
    busy = true
    try {
      const request = parse(line, prefs.revision)
      if (!request) return rejected
      const listing = await get("navigation")
      const fresh = projectNavigation(info, listing).workspaces
      const owners = workspaceKeys(info, listing, fresh)
      const member = keys.get(request.workspace)
      if (request.workspace && (!member || owners.get(request.workspace) !== member))
        return rejected
      const active = fresh.filter((row) => listed.has(row.id)).map(({ id }) => ({ id }))
      const current = new Set(active.map((row) => row.id))
      for (const id of listed) {
        if (!current.has(id)) active.push({ id })
      }
      const next = structuredClone(prefs)
      const key = edit(next, project(active).sections, request, member)
      if (!key) return rejected
      const result = workspaceSections(active, sections, next, keys)
      const rows = result.workspaces.map(({ id, section }) => ({ id, section }))
      const layout = { sections: result.sections, rows, revision: prefs.revision }
      const receipt = { route, ok: true, key, layout }
      if (Buffer.byteLength(JSON.stringify(receipt)) + 1 >= 2 ** 20) return rejected
      prefs = store.save(next)
      layout.revision = prefs.revision
      return receipt
    } catch {
      return rejected
    } finally {
      busy = false
    }
  }

  return { project, change, register, remove }
}
