import { hash, randomUUID } from "node:crypto"

import { effectiveGrouping } from "./pin-order-sections.mjs"
import { validId } from "./records.mjs"
import { inSavedOrder, moveSection, moveWorkspace } from "./section-order.mjs"
import { sectionPreferences } from "./section-preferences.mjs"
import { workspaceSections } from "./sections.mjs"
import {
  arrangingProjects,
  localProjectOrder,
  rankLocalProjects
} from "./sidebar-project-order.mjs"
import { projectNavigation, unique, workspaceKeys } from "./workspaces.mjs"

const route = "@section"
const rejected = Object.freeze({ route, ok: false })

export function sectionPanel({ repo, info, navigation, view, sections, get, pins }) {
  const scope = hash("sha256", JSON.stringify([info.id, info.machineId]))
  const store = sectionPreferences(repo, scope)
  const keys = workspaceKeys(info, navigation, unique(view.workspaces))
  const listed = new Set(view.workspaces.map((row) => row.id))
  const initial = new Map(view.workspaces.map((row) => [row.id, row]))
  let generation = 0
  let prefs
  try {
    prefs = store.load()
    if (get) view.section_revision = prefs.revision
  } catch {
    view.section_error = true
  }

  function project(rows, listing) {
    const owners = listing ? workspaceKeys(info, listing, rows) : keys
    const layout = workspaceSections(rows, sections, prefs, owners)
    rankLocalProjects(layout.workspaces, owners, prefs?.projectOrder)
    return layout
  }
  Object.assign(view, project(view.workspaces))

  function register(row, listing) {
    if (listed.has(row.id)) return
    const owner = workspaceKeys(info, listing, [row]).get(row.id)
    if (owner) keys.set(row.id, owner)
    listed.add(row.id)
    initial.set(row.id, row)
    generation++
  }

  function remove(id) {
    keys.delete(id)
    initial.delete(id)
    if (listed.delete(id)) generation++
  }

  function currentRows(listing) {
    const fresh = projectNavigation(info, listing).workspaces
    const owners = workspaceKeys(info, listing, fresh)
    const rows = Array.from(listed, (id) => ({ id }))
    const verified = new Map()
    for (const { id } of unique(rows)) {
      const owner = owners.get(id)
      if (owner && owner === keys.get(id)) verified.set(id, owner)
    }

    const order = fresh.map((row) => row.id)
    return { active: inSavedOrder(rows, order, (row) => row.id), verified, fresh }
  }

  let busy = false
  async function change(line) {
    if (!get || !prefs || busy) return rejected
    busy = true
    try {
      const request = sectionRequest(line, prefs.revision)
      if (!request || request.action === "share" || request.action === "local") return rejected
      const expected = generation
      const listing = await get("navigation")
      if (expected !== generation) return rejected

      const { active, verified, fresh } = currentRows(listing)
      const next = structuredClone(prefs)
      let key
      const arranging = arrangingProjects(request)
      if (arranging) {
        if (
          view.connection !== "interactive" ||
          effectiveGrouping(repo, view) !== "project" ||
          verified.size !== listed.size
        )
          return rejected
        const shown = project(fresh.filter((row) => listed.has(row.id))).workspaces
        next.projectOrder = localProjectOrder(
          info,
          listing,
          shown,
          initial.values(),
          verified,
          pins.current(),
          next,
          request
        )
        key = request.key
      } else {
        key = edit(next, project(active), request, { registered: keys, verified })
      }
      if (!key) return rejected

      const result = workspaceSections(active, sections, next, keys)
      const moving = request.workspace && request.anchor
      const rows = result.workspaces.map(({ id, section }) =>
        moving && !verified.has(id) ? { id, section, fixed: true } : { id, section }
      )
      if (arranging) {
        const ranked = Array.from(initial.values(), (row) => ({ ...row }))
        rankLocalProjects(ranked, verified, next.projectOrder)
        const ranks = new Map(ranked.map((row) => [row.id, row.project_rank]))
        for (const row of rows) row.project_rank = ranks.get(row.id)
      }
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

  function pinContext() {
    if (busy || !prefs || !get) return undefined
    return {
      prefs,
      sections,
      store,
      publish(next) {
        prefs = next
      }
    }
  }

  return { project, change, register, remove, pinContext }
}

export function sectionRequest(line, revision) {
  if (typeof line !== "string" || line.length > 2048 || !line.startsWith(route + ":"))
    return undefined
  const payload = line.slice(route.length + 1)
  const value = JSON.parse(payload)
  if (!value || value.revision !== revision) return undefined

  const count = Object.hasOwn(value, "anchor") ? 6 : 5
  const outsideStrings = payload.replace(/"(?:[^"\\]|\\.)*"/gu, "")
  if (outsideStrings.match(/:/g)?.length !== count) return undefined
  const { action, title, key, workspace, anchor = "" } = value
  if (![action, title, key, workspace, anchor].every((v) => typeof v === "string")) return undefined
  if (!validAction(action, key, workspace, anchor)) return undefined

  if (action === "create" || action === "rename") {
    if (!title.trim() || title.trim().length > 128 || /[\p{Cc}\p{Cs}]/u.test(title))
      return undefined
  } else if (title !== "") return undefined
  return { action, key, workspace, anchor, title: title.trim(), revision }
}

function validAction(action, key, workspace, anchor) {
  if (action === "share" || action === "local") return !workspace && !key && !anchor
  if (workspace && !validId(workspace)) return false
  if (action === "create") return !key && !anchor
  if (!key) return false
  if (arrangingProjects({ action }))
    return key === "list" && validId(workspace) && validId(anchor) && anchor !== workspace
  if (action === "before" || action === "after") {
    if (workspace) return validId(anchor) && anchor !== workspace
    return anchor !== "" && anchor !== key
  }
  if (anchor) return false
  if (action === "assign") return workspace !== ""
  return !workspace && ["rename", "up", "down", "delete"].includes(action)
}

function edit(prefs, layout, request, identities) {
  const { action, workspace, title } = request
  const keys = layout.sections.map((item) => item.key)
  let { key } = request
  if (action === "create") {
    if (keys.length >= 128) return undefined
    key = "section:local-" + randomUUID()
    prefs.created.push({ key, title })
  } else if (!keys.includes(key) && !(workspace && key === "list")) return undefined

  if (workspace) return moveWorkspace(prefs, layout.workspaces, identities, { ...request, key })
  if (action === "rename") renameSection(prefs, key, title)
  else if (action === "delete") deleteSection(prefs, key)
  else if (action !== "create") return moveSection(prefs, keys, request)
  return key
}

function renameSection(prefs, key, title) {
  const created = prefs.created.find((item) => item.key === key)
  if (created) created.title = title
  else {
    prefs.titles = prefs.titles.filter((item) => item.key !== key)
    prefs.titles.push({ key, title })
  }
}

function deleteSection(prefs, key) {
  if (!prefs.created.some((item) => item.key === key)) prefs.removed.push(key)
  prefs.created = prefs.created.filter((item) => item.key !== key)
  prefs.titles = prefs.titles.filter((item) => item.key !== key)
  prefs.order = prefs.order.filter((id) => id !== key)
  if (prefs.workspaceOrder)
    prefs.workspaceOrder = prefs.workspaceOrder.filter((item) => item.section !== key)
  for (const item of prefs.members) {
    if (item.section === key) item.section = "list"
  }
}
