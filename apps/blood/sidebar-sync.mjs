import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { archiveTargets } from "./archive-check.mjs"
import { droppedPins } from "./pin-order.mjs"
import { currentListing, pinKeys } from "./pin-panel.mjs"
import { workspaceSections } from "./sections.mjs"
import { assignProjectGroups } from "./sidebar-groups.mjs"
import { pinEdits, syncedPins } from "./sidebar-pin-edits.mjs"
import { arrangingProjects, projectEdits } from "./sidebar-project-order.mjs"
import { orderEdit, prepareEdits, readSidebarDocuments } from "./sidebar-replica.mjs"
import { sectionEdits } from "./sidebar-section-edits.mjs"
import { orderedWorkspaces, workspaceOrderChange } from "./sidebar-workspace-order.mjs"
import { projectNavigation } from "./workspaces.mjs"

function check(value) {
  if (!value) throw new Error("Sidebar information changed")
}

export function sidebarRows(info, listing, owners) {
  const rows = projectNavigation(info, listing).workspaces.filter((row) => owners.has(row.id))
  const verified = pinKeys(info, listing, rows)
  const archived = []
  if (verified.size !== owners.size) {
    const workspaces = listing.workspaces.map((row) => {
      if (!owners.has(row.id) || row.isArchived !== true || row.deletedAt != null) return row
      archived.push({ id: row.id, section: "list", fixed: true })
      return { ...row, isArchived: false, archivedAt: null }
    })
    const keys = pinKeys(info, { ...listing, workspaces }, archived)
    for (const [id, key] of keys) verified.set(id, key)
  }
  check(rows.length + archived.length === owners.size && isDeepStrictEqual(owners, verified))
  return { rows, archived }
}

export function placements(info, listing, owners, docs, epoch) {
  const active = sidebarRows(info, listing, owners)
  const rows = orderedWorkspaces(listing, active.rows)
  const positions = new Map(
    listing.workspaces.map((row) => [row.id, [row.sidebarPosition, row.sidebarOrderRevision]])
  )
  const ids = rows.map((row) => row.id)
  const order = ids.map((id) => [id, ...positions.get(id)])
  for (const item of active.archived) order.push([item.id, "archived"])
  const projects = assignProjectGroups(rows, info, listing, docs.preferences)
  const pinned = syncedPins(docs.preferences, ids)
  const data = workspaceSections(rows, docs.sections)
  const revision =
    "shared-" +
    hash(
      "sha256",
      JSON.stringify([
        docs.sections,
        docs.preferences.entries.find((item) => item.key === "sidebar.projectOrder"),
        order,
        Array.from(projects),
        epoch
      ])
    )
  const layout = {
    revision,
    sections: data.sections,
    rows: data.workspaces
      .map(({ id, section, project_rank }) =>
        project_rank ? { id, section, project_rank } : { id, section }
      )
      .concat(active.archived)
  }
  const reply = { layout, pinned }
  check(Buffer.byteLength(JSON.stringify(reply)) <= 900000)
  return { docs, reply, order, ids, projects }
}

export async function freshLayout(context, owners, epoch, cursor) {
  const { get, info, guard } = context
  guard()
  const [docs, listing] = await Promise.all([readSidebarDocuments(get), get("navigation")])
  guard()
  check(currentListing(info, listing, cursor))
  return { listing, state: placements(info, listing, owners, docs, epoch) }
}

function orderChange(listing, current, request) {
  if (!request.workspace || !request.anchor) return undefined
  const destination = current.reply.layout.rows.filter(
    (row) => !row.fixed && row.section === request.key
  )
  const ids = destination.map((row) => row.id)
  check(ids.includes(request.anchor))
  const order = workspaceOrderChange(listing, ids, request)
  return orderEdit(listing, request.workspace, order)
}

function planSection(listing, current, request) {
  if (!request) return {}
  if (arrangingProjects(request)) {
    const edits = projectEdits(current, listing, request)
    return { key: request.key, projects: prepareEdits(current.docs.preferences, edits) }
  }
  const { layout } = current.reply
  if (request.workspace) check(current.ids.includes(request.workspace))
  if (request.action !== "create" && request.key !== "list")
    check(layout.sections.some((item) => item.key === request.key))
  if (request.anchor && !request.workspace)
    check(layout.sections.some((item) => item.key === request.anchor))
  const { key, edits } = sectionEdits(current.docs.sections, request)
  const groups = prepareEdits(current.docs.sections, edits)
  const order = orderChange(listing, current, request)
  return { key, groups, order }
}

function planPin(listing, current, request) {
  if (!request) return {}
  const { pinned, edits } = pinEdits(current.docs.preferences, current.ids, request)
  if (request.action) {
    const expected = droppedPins(current.reply.pinned, request)
    check(expected && isDeepStrictEqual(expected, pinned))
  }
  const pins = prepareEdits(current.docs.preferences, edits)
  if (!request.pinned || !request.action) return { pinned, pins }
  const ids = current.reply.pinned
  const order = workspaceOrderChange(listing, ids, {
    workspace: request.id,
    anchor: request.anchor || ids.at(-1),
    action: request.action === "assign" ? "after" : request.action
  })
  return { pinned, pins, placement: orderEdit(listing, request.id, order) }
}

function checkLayout(next, section, key) {
  if (!section) return
  const { rows, sections } = next.reply.layout
  if (section.action === "delete") {
    check(!sections.some((item) => item.key === key))
    return
  }
  if (key !== "list") {
    const target = sections.find((item) => item.key === key)
    check(target && (!section.title || target.title === section.title))
  }
  if (!section.workspace || arrangingProjects(section)) return
  const dest = rows.filter((row) => row.section === key).map((row) => row.id)
  const index = dest.indexOf(section.workspace)
  check(index >= 0)
  if (section.anchor) check(dest[index + (section.action === "before" ? 1 : -1)] === section.anchor)
}

export async function savePlacement(context, current, requests) {
  const { info, owners, epoch, cursor, write, guard, verify } = context
  const { pin, section } = requests
  const revision = current.reply.layout.revision
  if (section) check(section.revision === revision)
  if (pin?.action) check(pin.revision === revision)
  const fresh = await freshLayout(context, owners, epoch, cursor)
  check(sameState(fresh.state, current))

  check(!pin || !arrangingProjects(section))
  const { key, groups, projects, order: moved } = planSection(fresh.listing, current, section)
  const { pinned, pins, placement } = planPin(fresh.listing, current, pin)
  check(!moved || !placement)
  const order = moved ?? placement
  const projected = order?.next ?? fresh.listing
  const docs = {
    sections: groups?.next ?? current.docs.sections,
    preferences: projects?.next ?? pins?.next ?? current.docs.preferences
  }
  const next = placements(info, projected, owners, docs, epoch)
  checkLayout(next, section, key)
  if (pin) check(isDeepStrictEqual(next.reply.pinned, pinned))

  let confirmed = fresh
  for (const [edit, field] of [
    [order, "order"],
    [groups, "sections"],
    [projects ?? pins, "preferences"]
  ]) {
    if (!edit) continue
    await verify()
    guard()
    await edit.apply(write)
    guard()
    const expectedDocs = { ...confirmed.state.docs }
    if (field !== "order") expectedDocs[field] = edit.next
    const expected = placements(info, projected, owners, expectedDocs, epoch)
    confirmed = await freshLayout(context, owners, epoch, confirmed.listing.eventCursor)
    check(sameState(expected, confirmed.state))
  }
  guard()
  check(sameState(confirmed.state, next))
  return { key, ...confirmed }
}

export function sameState(a, b) {
  return (
    isDeepStrictEqual(a.docs, b.docs) &&
    isDeepStrictEqual(a.projects, b.projects) &&
    isDeepStrictEqual(a.order, b.order)
  )
}

export async function retirePlacement(context, target) {
  const { info, owners, epoch, write, guard, verify } = context
  const id = target.owner.id
  const member = "member:" + id.toLowerCase()
  check(owners.has(id) && target.archived && target.cursor >= context.cursor)
  let cursor = target.cursor
  async function checked() {
    const snapshot = await freshLayout(context, owners, epoch, cursor)
    const archived = archiveTargets(info, snapshot.listing)(id)
    check(archived?.archived && isDeepStrictEqual(archived.owner, target.owner))
    check(archived.archivedAt === target.archivedAt && !snapshot.state.ids.includes(id))
    cursor = snapshot.listing.eventCursor
    return snapshot
  }
  let snapshot = await checked()
  for (const field of ["preferences", "sections"]) {
    const doc = snapshot.state.docs[field]
    let edits
    if (field === "preferences") {
      edits = pinEdits(doc, [id], { id, pinned: false }).edits
    } else {
      if (!doc.entries.some((item) => item.key === member && !item.deleted)) continue
      edits = [{ key: member, value: null, deleted: true }]
    }
    const edit = prepareEdits(doc, edits)
    if (!edit) continue
    await verify()
    guard()
    await edit.apply(write)
    guard()
    const saved = await checked()
    const docs = { ...snapshot.state.docs, [field]: edit.next }
    check(isDeepStrictEqual(saved.state.docs, docs))
    snapshot = saved
  }
  return snapshot
}
