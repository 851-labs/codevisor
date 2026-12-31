import { isDeepStrictEqual } from "node:util"

import { generalPreferences } from "./general-preferences.mjs"
import { moveWorkspace } from "./section-order.mjs"
import { workspaceSections } from "./sections.mjs"

const maxLayoutSections = 256

export function pinPlacement(context, rows, keys, request, previous) {
  const { prefs, sections, store } = context
  if (request.revision !== prefs.revision || !isDeepStrictEqual(prefs, store.load()))
    return undefined

  const before = workspaceSections(rows, sections, prefs, keys)
  if (previous.revision === prefs.revision && !sameMembership(previous, before)) return undefined
  if (!validTarget(before, request)) return undefined
  if (request.pinned) return () => verifyRevision(store, prefs.revision)
  if (typeof context.publish !== "function" || typeof store.save !== "function") return undefined

  const next = structuredClone(prefs)
  const move = { ...request, workspace: request.id }
  const identities = { registered: keys, verified: keys }
  if (!moveWorkspace(next, before.workspaces, identities, move)) return undefined
  if (!next.workspaceOrder?.length) delete next.workspaceOrder

  const result = workspaceSections(rows, sections, next, keys)
  const layout = sectionLayout(result, keys, request)
  if (!validLayout(before, layout, request)) return undefined
  return (verifyPins) => savePlacement(context, next, layout, verifyPins)
}

export function effectiveGrouping(repo, view) {
  const saved = repo && generalPreferences(repo).load().preferences.sidebar_grouping
  return !saved || saved === "automatic" ? view.grouping : saved
}

export function groupedAnchor(repo, view, row) {
  const grouping = effectiveGrouping(repo, view)
  if (grouping === "machine") return Boolean(view.machine)
  return grouping === "project" && Boolean(row.project_group && row.project_title)
}

function verifyRevision(store, revision) {
  if (store.load().revision !== revision) throw new Error("Stale pin drop")
}

function sameMembership(previous, current) {
  if (!isDeepStrictEqual(previous.sections, current.sections)) return false
  const members = new Map(previous.rows.map(({ id, section }) => [id, section]))
  return current.workspaces.every(
    ({ id, section }) => !members.has(id) || members.get(id) === section
  )
}

function validTarget({ sections, workspaces }, { id, pinned, key, anchor }) {
  const valid = new Set(sections.map((item) => item.key))
  if (sections.length > maxLayoutSections || valid.size !== sections.length) return false
  valid.add("list")
  const membership = new Map(workspaces.map((row) => [row.id, row.section]))
  if (!valid.has(membership.get(id))) return false
  if (pinned) return !anchor || valid.has(membership.get(anchor))
  return valid.has(key) && (!anchor || membership.get(anchor) === key)
}

function sectionLayout(result, keys, { anchor, revision }) {
  const rows = result.workspaces.map(({ id, section }) => {
    if (anchor && !keys.has(id)) return { id, section, fixed: true }
    return { id, section }
  })
  return { sections: result.sections, rows, revision }
}

function validLayout(before, layout, { id, key, action, anchor }) {
  if (!isDeepStrictEqual(before.sections, layout.sections)) return false
  const members = new Map(before.workspaces.map((row) => [row.id, row.section]))
  members.set(id, key)
  const target = []
  for (const row of layout.rows) {
    if (members.get(row.id) !== row.section) return false
    members.delete(row.id)
    if (row.section === key && !row.fixed) target.push(row.id)
  }
  if (members.size || !target.includes(id)) return false
  if (!anchor) return true
  return target[target.indexOf(id) + (action === "before" ? 1 : -1)] === anchor
}

function savePlacement({ store, prefs, publish }, next, layout, verifyPins) {
  verifyRevision(store, prefs.revision)
  if (isDeepStrictEqual(prefs, next)) return layout
  try {
    const saved = store.save(next)
    if (!saved.revision || prefs.revision === saved.revision) throw new Error("Stale pin drop")
    if (!matches(saved, next) || !isDeepStrictEqual(saved, store.load()))
      throw new Error("Unconfirmed section placement")
    verifyPins()
    publish(saved)
    return { ...layout, revision: saved.revision }
  } catch (error) {
    const current = store.load()
    if (current.revision !== prefs.revision && matches(current, next))
      store.save({ ...prefs, revision: current.revision })
    throw error
  }
}

function matches(saved, expected) {
  return isDeepStrictEqual(saved, { ...expected, revision: saved.revision })
}
