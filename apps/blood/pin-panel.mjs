import { createHash } from "node:crypto"

import { validId } from "./records.mjs"
import { ownedChat, projectNavigation, unique } from "./workspaces.mjs"

function inheritedPins(document) {
  if (document?.namespace !== "client-preferences" || !Array.isArray(document.entries))
    return new Set()
  const values = document.entries.filter((entry) => entry?.key === "sidebar.pinnedWorkspaces")
  if (values.length !== 1 || values[0].deleted || !Array.isArray(values[0].value)) return new Set()
  return new Set(values[0].value.filter(validId).map((id) => id.toLowerCase()))
}

function stamp(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
}

function targets(info, navigation, rows) {
  const projects = new Map(unique(navigation.projects).map((p) => [p.id, p]))
  const workspaces = new Map(unique(navigation.workspaces).map((w) => [w.id, w]))
  const sessions = new Map(unique(navigation.sessions ?? []).map((s) => [s.id, s]))
  const result = new Map()
  for (const row of rows) {
    const w = workspaces.get(row.id)
    const p = projects.get(w?.projectId)
    if (
      !w ||
      w.serverId !== info.id ||
      w.isArchived !== false ||
      w.archivedAt ||
      !stamp(w.createdAt) ||
      !p ||
      p.isBot ||
      !stamp(p.createdAt)
    )
      continue
    const main = sessions.get(w.mainSessionId ?? row.home?.id)
    if (main && ownedChat(main)) continue
    const identity = [info.id, info.machineId, p.id, p.createdAt, w.id, w.createdAt]
    result.set(w.id, createHash("sha256").update(JSON.stringify(identity)).digest("hex"))
  }
  return result
}

export function pinPanel({ info, navigation, view, preferences, store, get }) {
  const inherited = inheritedPins(preferences)
  const keys = targets(info, navigation, view.workspaces)
  function pinned(records) {
    const overrides = new Map(records.map((item) => [item.key, item.pinned]))
    const ids = []
    for (const [id, key] of keys) {
      if (overrides.get(key) ?? inherited.has(id.toLowerCase())) ids.push(id)
    }
    return ids
  }
  for (const row of view.workspaces) {
    if (keys.has(row.id)) row.pinnable = true
  }
  try {
    view.pinned = pinned(store.load())
  } catch {
    view.pinned = pinned([])
    view.pin_error = true
  }
  function register(row, listing) {
    const key = targets(info, listing, [row]).get(row.id)
    if (!key || (keys.has(row.id) && keys.get(row.id) !== key)) return
    row.pinnable = true
    keys.set(row.id, key)
  }
  let busy = false
  async function change(route) {
    const rejected = { route: "@pin", ok: false }
    if (
      busy ||
      !get ||
      typeof route !== "string" ||
      !route.startsWith("@pin:") ||
      route.length > 256
    )
      return rejected
    busy = true
    try {
      const body = JSON.parse(route.slice(5))
      if (Object.keys(body).length !== 2 || !validId(body.id) || typeof body.pinned !== "boolean")
        return rejected
      const key = keys.get(body.id)
      if (!key) return rejected
      const listing = await get("navigation")
      const fresh = projectNavigation(info, listing)
      if (targets(info, listing, fresh.workspaces).get(body.id) !== key) return rejected
      const ordered = new Map(fresh.workspaces.map((w, i) => [w.id, i]))
      const result = pinned(store.set({ key, pinned: body.pinned }))
      result.sort((a, b) => (ordered.get(a) ?? Infinity) - (ordered.get(b) ?? Infinity))
      return { route: "@pin", ok: true, key: body.id, enabled: body.pinned, pinned: result }
    } catch {
      return rejected
    } finally {
      busy = false
    }
  }
  function current() {
    try {
      return pinned(store.load())
    } catch {
      return undefined
    }
  }
  function remove(id) {
    keys.delete(id)
  }
  return { register, change, current, remove }
}
