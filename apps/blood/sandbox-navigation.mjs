import { isDeepStrictEqual } from "node:util"

import { launchFolder } from "./launch-project.mjs"
import { timestamp, validId } from "./records.mjs"

function ensure(value) {
  if (!value) throw new Error("Sandbox assignment changed.")
}

function same(a, b) {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase()
}

function only(rows, id) {
  const found = rows.filter((row) => same(row?.id, id))
  ensure(found.length === 1 && found[0].id === id)
  return found[0]
}

function scopeOf(listing, box) {
  const { workspaceId, remoteProjectId, machineId } = box
  const { workspaces, projects } = listing
  const workspace = only(workspaces, workspaceId)
  const project = only(projects, remoteProjectId)
  ensure(workspace.projectId === remoteProjectId && workspace.serverId === machineId)
  ensure(workspace.isArchived === false && !workspace.archivedAt && timestamp(workspace.createdAt))
  ensure(
    !workspace.isBot && !workspace.disabled && !workspace.blocked && workspace.enabled !== false
  )
  ensure(!project.isCloning && !project.deletedAt)
  ensure(isDeepStrictEqual(workspace.labels, { "codevisor-sandbox": box.id }))
  ensure(
    !workspaces.some((row) => row !== workspace && same(row?.labels?.["codevisor-sandbox"], box.id))
  )
  const folder = launchFolder(projects, machineId, remoteProjectId, box)
  ensure(!workspace.rootDirectory || workspace.rootDirectory === folder.path)
  const identity = { ...folder, createdWorkspace: workspace.createdAt }
  return { workspace, project, identity }
}

function validateCheckout(listing, box, workspace, path) {
  const { checkouts } = listing
  if (workspace.defaultCheckoutId === undefined) {
    ensure(workspace.mainSessionId === undefined && workspace.rootDirectory === undefined)
    return undefined
  }
  ensure(validId(workspace.defaultCheckoutId))
  const checkout = only(checkouts, workspace.defaultCheckoutId)
  ensure(checkout.serverId === box.machineId && checkout.projectId === box.remoteProjectId)
  ensure(
    checkout.path === path &&
      checkout.retiredAt == null &&
      !checkout.worktreeId &&
      !checkout.worktreeName
  )
  ensure(
    !checkouts.some(
      (row) =>
        row !== checkout && row?.path === path && row.serverId === box.machineId && !row.retiredAt
    )
  )
  ensure(timestamp(checkout.createdAt))
  return { id: checkout.id, createdAt: checkout.createdAt }
}

function members(listing, box, workspace) {
  const { workspaceId, remoteProjectId, machineId } = box
  const sessions = [],
    panes = []
  const ids = new Set()
  for (const row of listing.sessions) {
    if (!same(row?.workspaceId, workspaceId)) continue
    ensure(
      row.workspaceId === workspaceId &&
        row.serverId === machineId &&
        row.projectId === remoteProjectId
    )
    ensure(validId(row.id) && !ids.has(row.id.toLowerCase()))
    ids.add(row.id.toLowerCase())
    sessions.push(row)
  }
  if (workspace.mainSessionId === undefined) ensure(sessions.length === 0)
  else ensure(only(sessions, workspace.mainSessionId))
  for (const row of listing.sessions) {
    if (row?.workspaceId !== workspaceId && typeof row?.id === "string")
      ensure(!ids.has(row.id.toLowerCase()))
  }
  for (const row of listing.workspaces) {
    if (row !== workspace && typeof row?.mainSessionId === "string")
      ensure(!ids.has(row.mainSessionId.toLowerCase()))
  }
  const local = new Set()
  const other = new Set()
  const terminals = new Map()
  for (const row of listing.panes) {
    const mine = same(row?.workspaceId, workspaceId)
    if (row?.resourceKind === "session" && typeof row.resourceId === "string")
      ensure(ids.has(row.resourceId.toLowerCase()) === mine)
    if (typeof row?.id !== "string") continue
    const id = row.id.toLowerCase()
    if (row.paneType === "terminal" || row.resourceKind === "terminal") {
      const key = row.resourceId ?? row.id
      if (typeof key === "string") {
        const canonical = key.toLowerCase()
        const used = terminals.get(canonical)
        ensure(used === undefined || (!mine && !used))
        terminals.set(canonical, mine)
        if (canonical[36] === ":" && ids.has(canonical.slice(0, 36))) ensure(mine)
      }
    }
    if (!mine) {
      other.add(id)
      continue
    }
    ensure(row.workspaceId === workspaceId && !local.has(id))
    local.add(id)
    panes.push(row)
  }
  for (const id of local) ensure(!other.has(id))
  return { sessions, panes }
}

export function sandboxNavigation(box) {
  let owner, checkout
  return (listing) => {
    const { workspace, project, identity } = scopeOf(listing, box)
    const place = validateCheckout(listing, box, workspace, identity.path)
    ensure(!owner || isDeepStrictEqual(identity, owner))
    ensure(!checkout || isDeepStrictEqual(place, checkout))
    const { sessions, panes } = members(listing, box, workspace)
    owner ??= identity
    checkout ??= place
    return {
      ...listing,
      projects: [project],
      workspaces: [{ ...workspace, labels: {} }],
      sessions,
      panes,
      checkouts: listing.checkouts.filter((row) => row?.projectId === project.id)
    }
  }
}
