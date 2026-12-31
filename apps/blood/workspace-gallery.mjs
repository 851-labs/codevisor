import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { timestamp } from "./records.mjs"
import { treeRead } from "./remote-tree.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

export function galleryRoot(route, kind) {
  const prefix = kind + ":"
  if (typeof route !== "string" || !route.startsWith(prefix)) return undefined
  const root = route.slice(prefix.length)
  if (/^tree:\d{1,4}$/.test(root)) return root
  return root.startsWith("@folder:") && treeRead(root) ? root : undefined
}

export async function gallerySnapshot(context, get, list, isCurrent) {
  const { info, routes, inspector, projectNavigation: projectChats = projectNavigation } = context
  const nav = await get("navigation")
  if (
    !isCurrent() ||
    nav.deleted !== undefined ||
    !Number.isSafeInteger(nav.eventCursor) ||
    nav.eventCursor < list.cursor ||
    !publicRow(nav) ||
    !local(info, nav)
  )
    throw new Error("Stale workspace")
  const fresh = projectChats(info, nav)
  for (const scope of [fresh.routes, routes]) {
    if (!isDeepStrictEqual(inspector.owner(list.root, scope), list.owner))
      throw new Error("Workspace changed")
  }
  const { workspace, project } = list.owner
  const current = unique(nav.workspaces).find((row) => row.id === workspace)
  if (
    !publicRow(current) ||
    !local(info, current) ||
    current.projectId !== project ||
    current.isArchived
  )
    throw new Error("Workspace unavailable")
  list.cursor = nav.eventCursor
  const sessions = new Map()
  for (const row of unique(nav.sessions)) {
    if (
      row.workspaceId !== workspace ||
      row.projectId !== project ||
      !local(info, row) ||
      row.isArchived
    )
      continue
    const { origin: _origin, ...rest } = row
    if (publicRow(rest) && timestamp(row.createdAt)) sessions.set(row.id, row)
  }
  return sessions
}

function local(info, row) {
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
  )
}

export function publicRow(row) {
  return (
    publicSource(row) &&
    ![row, row.meta, row._meta, row.metadata].some(
      (r) =>
        r?.redacted ||
        r?.isRedacted ||
        r?.sensitive ||
        r?.isSensitive ||
        r?.stale ||
        r?.isStale ||
        r?.confidential ||
        r?.isConfidential
    )
  )
}
