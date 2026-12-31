import { randomUUID } from "node:crypto"

import { isUuid } from "../../packages/db/src/ids.ts"
import { effectiveGrouping, groupedAnchor } from "./pin-order-sections.mjs"
import { pinRequest } from "./pin-order.mjs"
import { currentListing, pinKeys } from "./pin-panel.mjs"
import { sidebarPacket } from "./project-packets.mjs"
import { sectionRequest } from "./section-panel.mjs"
import { workspaceSections } from "./sections.mjs"
import { assignProjectGroups } from "./sidebar-groups.mjs"
import { syncedPins } from "./sidebar-pin-edits.mjs"
import { arrangingProjects } from "./sidebar-project-order.mjs"
import { layoutChoice, readSidebarDocuments, sidebarDocuments } from "./sidebar-replica.mjs"
import {
  freshLayout,
  placements,
  retirePlacement,
  sameState,
  savePlacement,
  sidebarRows
} from "./sidebar-sync.mjs"

function check(condition) {
  if (!condition) throw new Error("The sidebar changed")
}

function localLayout(local, rows, listing) {
  const revision = local.groups.pinContext()?.prefs.revision
  const pinned = local.pins.current()
  check(pinned && revision)
  const result = local.groups.project(rows, listing)
  const layout = {
    revision,
    sections: result.sections,
    rows: result.workspaces.map(({ id, section, project_rank }) =>
      project_rank ? { id, section, project_rank } : { id, section }
    )
  }
  return { layout, pinned }
}

export function sharedSidebar(context, documents, local) {
  const { get, repo, info, navigation, view, write } = context
  if (!write || !get || view.connection !== "interactive" || typeof repo !== "function")
    return local

  let choice, enabled
  try {
    choice = layoutChoice(repo, info)
    enabled = choice.load().enabled
  } catch {
    view.section_error = true
    return local
  }

  const rows = new Map(view.workspaces.map((row) => [row.id, row]))
  const owners = pinKeys(info, navigation, view.workspaces)
  function complete() {
    return rows.size === owners.size && Array.from(rows.keys()).every(isUuid)
  }
  if (!enabled && !complete()) return local
  let cursor = navigation.eventCursor
  let current
  let revision = 0
  let epoch = randomUUID()
  let stale = false
  let due = 0
  let busy = false
  view.sync_sidebar = true
  if (enabled) {
    try {
      check(complete())
      const docs = sidebarDocuments(documents)
      current = placements(info, navigation, owners, docs, epoch)
      const fresh = current.ids.map((id) => rows.get(id))
      Object.assign(view, workspaceSections(fresh, docs.sections))
      const ranks = new Map(current.reply.layout.rows.map((row) => [row.id, row.project_rank]))
      for (const row of view.workspaces) {
        const rank = ranks.get(row.id)
        if (rank) row.project_rank = rank
        else delete row.project_rank
      }
      view.pinned = current.reply.pinned
      view.section_revision = current.reply.layout.revision
      view.pin_error = false
      view.section_error = false
    } catch {
      view.section_revision = "shared-" + epoch
      view.section_error = true
    }
  }

  function ordered(listing) {
    check(complete())
    const active = sidebarRows(info, listing, owners)
    return active.rows.concat(active.archived).map(({ id }) => rows.get(id))
  }

  function register(row, listing) {
    local.pins.register(row, listing)
    rows.set(row.id, row)
    const key = pinKeys(info, listing, [row]).get(row.id)
    if (key) owners.set(row.id, key)
    else owners.delete(row.id)
    due = 0
    revision++
  }

  function remove(id) {
    local.pins.remove(id)
    if (!rows.delete(id)) return
    owners.delete(id)
    due = 0
    revision++
  }

  function project(items, listing) {
    if (!enabled || !current) return local.groups.project(items, listing)
    const layout = workspaceSections(items, current.docs.sections)
    if (listing)
      assignProjectGroups(layout.workspaces, info, listing, current.docs.preferences, view.projects)
    return layout
  }

  function pinsNow() {
    if (!enabled) return local.pins.current()
    if (current) {
      const visible = current.ids.filter((id) => owners.has(id))
      const known = new Set(current.reply.layout.rows.map((row) => row.id))
      const arrivals = Array.from(owners.keys()).filter((id) => !known.has(id))
      return syncedPins(current.docs.preferences, visible.concat(arrivals))
    }
    return undefined
  }

  function scope() {
    const stamp = revision
    const guard = () => check(stamp === revision && enabled === choice.load().enabled)
    return { get, write, info, owners, cursor, epoch, guard, verify: () => choice.verify(get) }
  }

  async function switchLayout(share, request) {
    check(share !== enabled)
    const expected =
      current?.reply.layout.revision ??
      (enabled ? view.section_revision : local.groups.pinContext()?.prefs.revision)
    check(expected === request.revision)
    const snapshot = scope()
    await snapshot.verify()
    snapshot.guard()
    const setting = choice.load()
    let reply
    let next
    const token = randomUUID()
    if (share) {
      check(complete())
      const fresh = await freshLayout(snapshot, owners, token, cursor)
      ordered(fresh.listing)
      next = fresh.state
      reply = next.reply
      cursor = fresh.listing.eventCursor
    } else {
      const listing = await get("navigation")
      check(currentListing(info, listing, cursor))
      reply = localLayout(local, ordered(listing), listing)
      cursor = listing.eventCursor
    }
    snapshot.guard()
    check(Buffer.byteLength(JSON.stringify(reply)) <= 900000)
    setting.choose(share)
    current = next
    epoch = token
    enabled = share
    return { route: "@section", ok: true, enabled: share, ...reply }
  }

  async function submit(requests) {
    check(enabled && current && complete())
    const snapshot = scope()
    const saved = await savePlacement(snapshot, current, requests)
    snapshot.guard()
    current = saved.state
    cursor = saved.listing.eventCursor
    return saved
  }

  async function changeSection(line) {
    const key = enabled
      ? (current?.reply.layout.revision ?? view.section_revision)
      : local.groups.pinContext()?.prefs.revision
    const request = sectionRequest(line, key)
    check(request)
    if (request.action === "local" || request.action === "share")
      return switchLayout(request.action === "share", request)
    if (!enabled) return local.groups.change(line)
    if (arrangingProjects(request)) check(effectiveGrouping(repo, view) === "project")
    const { key: target, state } = await submit({ section: request })
    return { route: "@section", ok: true, key: target, layout: state.reply.layout }
  }

  async function pin(line) {
    if (!enabled) return local.pins.change(line, local.groups.pinContext)
    const request = pinRequest(line)
    check(request && owners.has(request.id))
    let section
    if (request.action && !request.pinned) {
      if (request.anchor && request.key === "list") {
        check(rows.has(request.anchor) && !groupedAnchor(repo, view, rows.get(request.anchor)))
      }
      section = { ...request, title: "", workspace: request.id }
    }
    const { state } = await submit({ pin: request, section })
    const { pinned, layout } = state.reply
    const reply = { route: "@pin", ok: true, key: request.id, enabled: request.pinned, pinned }
    if (request.action) reply.layout = layout
    return reply
  }

  async function guarded(route, line, execute) {
    const rejected = { route, ok: false }
    if (busy) return rejected
    busy = true
    let lease
    try {
      if (enabled || route === "@section") lease = choice.acquire()
      check(enabled === choice.load().enabled)
      return await execute(line)
    } catch {
      stale = true
      return rejected
    } finally {
      lease?.()
      busy = false
      due = 0
      revision++
    }
  }

  async function retire(target) {
    if (!enabled) return true
    const result = await guarded("@archive", target, async () => {
      check(complete() && current)
      const snapshot = scope()
      const fresh = await retirePlacement(snapshot, target)
      snapshot.guard()
      current = fresh.state
      cursor = fresh.listing.eventCursor
      return { ok: true }
    })
    return result.ok
  }

  function ready(now) {
    return enabled && !busy && now >= due
  }

  async function observe(now) {
    if (!enabled || busy) return undefined
    const stamp = revision
    let docs
    try {
      const records = await readSidebarDocuments(get)
      await choice.verify(get)
      docs = records
    } catch {
      docs = undefined
    }
    return (listing, reply) => {
      if (!enabled || busy || stamp !== revision) return
      due = now + 15000
      try {
        check(docs && complete() && choice.load().enabled && currentListing(info, listing, cursor))
        const next = placements(info, listing, owners, docs, epoch)
        cursor = listing.eventCursor
        if (!stale && current && sameState(current, next)) return
        const changed = { ...reply, ...next.reply }
        if (Buffer.byteLength(JSON.stringify(sidebarPacket(changed))) + 1 >= 2 ** 20) {
          due = now
          stale = true
          return
        }
        Object.assign(reply, next.reply)
        current = next
        stale = false
      } catch {
        reply.section_error = true
        stale = true
      }
    }
  }

  return {
    pins: { register, remove, current: pinsNow, change: (line) => guarded("@pin", line, pin) },
    groups: {
      ...local.groups,
      project,
      change: (line) => guarded("@section", line, changeSection)
    },
    mirror: { ready, observe, retire, active: () => enabled && !busy }
  }
}
