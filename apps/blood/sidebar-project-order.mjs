import { hash } from "node:crypto"

import { assignProjectGroups } from "./sidebar-groups.mjs"

const preference = "sidebar.projectOrder"

function check(ok) {
  if (!ok) throw new Error("Project groups changed")
}

export function arrangingProjects(request) {
  return request?.action === "projectBefore" || request?.action === "projectAfter"
}

function arranged(rows, pinned, keys, saved, request) {
  check(request.key === "list" && arrangingProjects(request) && Array.isArray(pinned))
  const shown = new Map()
  const members = new Map()
  const hidden = new Set(pinned)
  for (const row of rows) {
    if (row.section !== "list" || row.fixed || hidden.has(row.id)) continue
    const group = keys.get(row.id)
    if (!group) continue
    members.set(row.id, group)
    if (!shown.has(group)) shown.set(group, row.project_rank || (row.no_project ? -1 : Infinity))
  }
  const source = members.get(request.workspace)
  const anchor = members.get(request.anchor)
  check(source && anchor && source !== anchor)
  const next = Array.from(shown.keys()).toSorted((a, b) => shown.get(a) - shown.get(b))
  next.splice(next.indexOf(source), 1)
  next.splice(next.indexOf(anchor) + Number(request.action === "projectAfter"), 0, source)
  const order = new Set([...saved, ...next])
  let i = 0
  return Array.from(order, (key) => (shown.has(key) ? next[i++] : key))
}

export function projectEdits(current, listing, request) {
  const record = current.docs.preferences.entries.find((item) => item.key === preference)
  const saved = !record || record.deleted ? [] : record.value
  check(Array.isArray(saved) && saved.every((key) => typeof key === "string" && key !== ""))
  const archived = new Set(
    listing.workspaces
      .filter((w) => w.isArchived && !w.deletedAt)
      .map((w) => "no-project:" + w.id.toUpperCase())
  )
  const { layout, pinned } = current.reply
  const rows = layout.rows.map((row) => ({
    ...row,
    no_project: current.projects.get(row.id)?.startsWith("no-project:")
  }))
  const order = arranged(
    rows,
    pinned,
    current.projects,
    saved.filter((key) => !archived.has(key)),
    request
  )
  if (order.length === saved.length && order.every((key, i) => key === saved[i])) return []
  return [{ key: preference, value: order }]
}

function localKey(row, owners) {
  if (row.no_project) {
    const owner = owners.get(row.id)
    return owner && hash("sha256", "no-project:" + owner)
  }
  if (row.project_group && row.project_title) return hash("sha256", "project:" + row.project_group)
  return undefined
}

export function rankLocalProjects(rows, owners, order) {
  if (!order) return
  const ranks = new Map(order.map((key, i) => [key, i + 1]))
  for (const row of rows) row.project_rank = ranks.get(localKey(row, owners)) ?? 0
}

export function localProjectOrder(info, listing, active, visible, owners, pinned, prefs, request) {
  const previous = new Map(Array.from(visible, (row) => [row.id, row]))
  assignProjectGroups(active, info, listing)
  const keys = new Map()
  for (const row of active) {
    const old = previous.get(row.id)
    check(old && owners.has(row.id))
    const key = localKey(row, owners)
    check(key === localKey(old, owners))
    if (key) keys.set(row.id, key)
    row.project_rank = old.project_rank
  }
  rankLocalProjects(active, owners, prefs.projectOrder)
  return arranged(active, pinned, keys, prefs.projectOrder ?? [], request)
}
