import { timestamp, validId } from "./records.mjs"
import {
  initialWorkspacePosition,
  isWorkspacePosition,
  workspacePositionBetween
} from "./sidebar-positions.mjs"

export function workspaceOrderChange(navigation, ids, request) {
  const { workspace, action, anchor } = request
  if (action !== "before" && action !== "after") throw new Error("Invalid workspace move")
  if (!validId(workspace) || !validId(anchor) || workspace === anchor)
    throw new Error("Invalid workspace anchor")
  if (!Array.isArray(ids) || !ids.includes(anchor)) throw new Error("Missing destination anchor")

  const rows = readRows(navigation, ids, workspace)
  for (let i = 1; i < ids.length; i++) {
    if (!precedes(rows.get(ids[i - 1]), rows.get(ids[i]))) throw new Error("Stale workspace order")
  }
  const source = rows.get(workspace)
  const expectedRevision = orderRevision(source.revision)
  const others = ids.filter((id) => id !== workspace)
  const index = others.indexOf(anchor) + (action === "after" ? 1 : 0)
  if (ids.indexOf(workspace) === index) return undefined

  const lower = rows.get(others[index - 1])?.position
  const upper = rows.get(others[index])?.position
  const position = workspacePositionBetween(lower, upper, workspace)
  if (!position || !isWorkspacePosition(position)) throw new Error("No room between workspaces")
  if (position === source.position) return undefined
  return { position, expectedRevision }
}

export function orderedWorkspaces(navigation, rows) {
  const positions = readRows(
    navigation,
    rows.map((row) => row.id)
  )
  return rows.toSorted((a, b) => {
    if (a.id === b.id) return 0
    return precedes(positions.get(a.id), positions.get(b.id)) ? -1 : 1
  })
}

function readRows(navigation, ids, workspace) {
  if (!Array.isArray(navigation?.workspaces)) throw new Error("Missing workspaces")
  const wanted = requestedIds(ids, workspace)
  const rows = new Map()
  for (const row of navigation.workspaces) {
    if (!validId(row?.id)) continue
    const id = wanted.get(row.id.toLowerCase())
    if (!id) continue
    if (id !== row.id || rows.has(id)) throw new Error("Ambiguous workspace")
    rows.set(id, placement(row))
  }
  if (rows.size !== wanted.size) throw new Error("Missing workspace")

  return rows
}

function requestedIds(ids, workspace) {
  const selected = new Set(ids)
  if (selected.size !== ids.length) throw new Error("Duplicate workspace in destination")
  if (workspace !== undefined) selected.add(workspace)

  const wanted = new Map()
  for (const id of selected) {
    if (!validId(id)) throw new Error("Invalid workspace ID")
    wanted.set(id.toLowerCase(), id)
  }
  if (wanted.size !== selected.size) throw new Error("Ambiguous workspace")
  return wanted
}

function placement(row) {
  if (row.isArchived || row.archivedAt != null) throw new Error("Archived workspace")
  return {
    id: row.id,
    serverId: row.serverId,
    position: effectivePosition(row),
    revision: row.sidebarOrderRevision
  }
}

function precedes(left, right) {
  if (left.position !== right.position) return left.position < right.position
  if (left.serverId !== right.serverId) return left.serverId < right.serverId
  return left.id < right.id
}

function effectivePosition({ sidebarPosition, createdAt, id }) {
  if (sidebarPosition !== undefined) {
    if (typeof sidebarPosition !== "string") throw new Error("Invalid workspace position")
    if (isWorkspacePosition(sidebarPosition)) return sidebarPosition
  }
  if (!timestamp(createdAt)) throw new Error("Missing workspace creation time")
  return initialWorkspacePosition(Date.parse(createdAt), id)
}

function orderRevision(revision = 0) {
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid order revision")
  return Math.max(1, revision)
}
