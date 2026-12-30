import { isDeepStrictEqual } from "node:util"

import { groupedAnchor, pinPlacement } from "./pin-order-sections.mjs"
import { droppedPins, pinRequest, pinUpdate, visiblePins } from "./pin-order.mjs"
import { validId } from "./records.mjs"
import { projectNavigation, unique, workspaceKeys } from "./workspaces.mjs"

const route = "@pin"
const rejected = Object.freeze({ route, ok: false })

export function pinPanel({ repo, info, navigation, view, preferences, store, get }) {
  const inherited = inheritedPins(preferences)
  const active = unique(view.workspaces).filter((row) => !row.archived)
  const listed = new Map(active.map((row) => [row.id, row]))
  let keys = pinKeys(info, navigation, active)
  let cursor = navigation.eventCursor
  let generation = 0
  let busy = false
  let known
  let arrivals
  let layout

  for (const row of active) {
    if (keys.has(row.id)) row.pinnable = true
  }
  view.pinned = current()
  if (!view.pinned) {
    view.pinned = visiblePins(keys, inherited, { pins: [] })
    view.pin_error = true
  }

  function current() {
    try {
      if (arrivals) {
        const fresh = verify(arrivals)
        if (!fresh) return undefined
        keys = fresh.keys
        arrivals = undefined
      }
      const snapshot = store.snapshot?.() ?? { pins: store.load() }
      known = visiblePins(keys, inherited, snapshot)
      return known.slice()
    } catch {
      return undefined
    }
  }

  function register(row, listing) {
    if (!validId(row.id) || row.archived) return
    if (Array.from(listed.keys()).some((id) => id.toLowerCase() === row.id.toLowerCase())) return
    listed.set(row.id, row)
    generation++
    const key = pinKeys(info, listing, [row]).get(row.id)
    if (!key) return
    row.pinnable = true
    keys.set(row.id, key)
    arrivals = listing
  }

  function remove(id) {
    if (!listed.delete(id)) return
    generation++
    keys.delete(id)
    known = known?.filter((pin) => pin !== id)
  }

  function permitted(request) {
    if (!keys.has(request.id)) return false
    if (!request.action) return true
    if (view.connection !== undefined && view.connection !== "interactive") return false
    if (!request.anchor) return true
    if (!keys.has(request.anchor)) return false
    return request.key !== "list" || !groupedAnchor(repo, view, listed.get(request.anchor))
  }

  function verify(listing) {
    if (!currentListing(info, listing, cursor)) return undefined
    const rows = projectNavigation(info, listing).workspaces.filter((row) => listed.has(row.id))
    const eligible = rows.filter((row) => keys.has(row.id))
    const verified = pinKeys(info, listing, eligible)
    if (!isDeepStrictEqual(keys, verified)) return undefined
    cursor = listing.eventCursor
    return { rows, keys: verified }
  }

  async function change(line, pinContext) {
    if (busy || !get) return rejected
    busy = true
    try {
      const request = pinRequest(line)
      if (!request || !permitted(request)) return rejected
      if (request.action && pinContext?.()?.prefs?.revision !== request.revision) return rejected

      const expected = generation
      const listing = await get("navigation")
      if (generation !== expected || !permitted(request)) return rejected
      const fresh = verify(listing)
      if (!fresh) return rejected

      let receipt
      if (request.action) {
        if (fresh.rows.length !== listed.size) return rejected
        receipt = drop(request, pinContext(), fresh)
      } else {
        receipt = toggle(request, fresh.keys)
      }
      if (!receipt) return rejected
      keys = fresh.keys
      arrivals = undefined
      known = receipt.pinned.slice()
      if (receipt.layout) layout = receipt.layout
      return receipt
    } catch {
      return rejected
    } finally {
      busy = false
    }
  }

  function toggle(request, verified) {
    const { id, pinned } = request
    if (!pinned && store.snapshot) {
      const previous = store.snapshot()
      const visible = visiblePins(verified, inherited, previous)
      if (previous.order.includes(verified.get(id)) && visible.includes(id))
        return saveOrder(request, verified, previous, visible)
    }

    const pins = store.set({ key: verified.get(id), pinned })
    const snapshot = store.snapshot?.() ?? { pins }
    const result = visiblePins(verified, inherited, snapshot)
    if (result.includes(id) !== pinned) return undefined
    return { route, ok: true, key: id, enabled: pinned, pinned: result }
  }

  function drop(request, context, { rows, keys: verified }) {
    if (!context || !known) return undefined
    const snapshot = store.snapshot()
    const pins = visiblePins(verified, inherited, snapshot)
    if (!isDeepStrictEqual(pins, known)) return undefined

    const previous = layout ?? {
      revision: view.section_revision,
      sections: view.sections,
      rows: view.workspaces
    }
    const place = pinPlacement(context, rows, verified, request, previous)
    if (!place) return undefined
    return saveOrder(request, verified, snapshot, pins, place)
  }

  function saveOrder(request, verified, snapshot, pins, place) {
    const next = droppedPins(pins, request)
    if (!next) return undefined
    const update = pinUpdate(verified, snapshot.order, pins, next, request)
    const result = snapshot.commit(update, (verifyPins) => {
      const saved = visiblePins(verified, inherited, verifyPins())
      if (!isDeepStrictEqual(saved, next)) throw new Error("Unconfirmed pin order")
      return place?.(verifyPins)
    })
    const receipt = { route, ok: true, key: request.id, enabled: request.pinned, pinned: next }
    if (result) receipt.layout = result
    return receipt
  }

  return { register, change, current, remove }
}

function inheritedPins(document) {
  if (document?.namespace !== "client-preferences" || !Array.isArray(document.entries))
    return new Set()
  const values = document.entries.filter((entry) => entry?.key === "sidebar.pinnedWorkspaces")
  if (values.length !== 1 || values[0].deleted || !Array.isArray(values[0].value)) return new Set()
  return new Set(values[0].value.filter(validId).map((id) => id.toLowerCase()))
}

export function currentListing(info, listing, cursor) {
  if (listing.deleted !== undefined || (info.kind !== undefined && info.kind !== "local"))
    return false
  if (listing.serverId !== undefined && listing.serverId !== info.id) return false
  if (listing.machineId !== undefined && listing.machineId !== info.machineId) return false
  if (listing.eventCursor === undefined) return cursor === undefined
  return (
    Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= Math.max(0, cursor ?? 0)
  )
}

export function pinKeys(info, listing, rows) {
  const keys = workspaceKeys(info, listing, rows)
  const projects = new Map(unique(listing.projects).map((project) => [project.id, project]))
  for (const workspace of listing.workspaces) {
    if (!keys.has(workspace?.id)) continue
    const project = projects.get(workspace.projectId)
    if (
      workspace.deletedAt != null ||
      workspace.archivedAt != null ||
      !activeProject(project, info.id)
    )
      keys.delete(workspace.id)
  }
  return keys
}

function activeProject(project, server) {
  if (project.deletedAt != null || project.isArchived || project.archivedAt != null) return false
  return project.serverId === undefined || project.serverId === server
}
