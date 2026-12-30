import { basename, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { documentRoute } from "./documents.mjs"
import { validId } from "./records.mjs"
import { projectNavigation } from "./workspaces.mjs"

export const under = (path, base) => path === base || path.startsWith(base + sep)

function related(navigation, source, from, to) {
  return navigation.panes.filter((pane) => {
    if (pane.paneType !== "file" || typeof pane.resourceId !== "string") return false
    const workspace = navigation.workspaces.find((w) => w.id === pane.workspaceId)
    if ((pane.resourceServerId ?? workspace?.serverId) !== source.serverId) return false
    return under(pane.resourceId, from) || under(pane.resourceId, to)
  })
}

export function activeOwner(row, source) {
  return (
    row &&
    (row.serverId === undefined || row.serverId === source.serverId) &&
    (row.projectId === undefined || row.projectId === source.projectId) &&
    (row.workspaceId === undefined || row.workspaceId === source.workspaceId) &&
    (row.isArchived === undefined || row.isArchived === false) &&
    row.archivedAt == null &&
    row.deletedAt == null &&
    row.retiredAt == null &&
    !row.deleted &&
    !row.isDeleted &&
    !row.blocked &&
    (row.isActive === undefined || row.isActive === true) &&
    (row.enabled === undefined || row.enabled === true) &&
    (row.disabled === undefined || row.disabled === false)
  )
}

function sameOwner(source, tab) {
  return (
    tab &&
    tab.root === source.root &&
    tab.workspaceId === source.workspaceId &&
    tab.workspaceCreated === source.workspaceCreated &&
    tab.projectId === source.projectId &&
    tab.serverId === source.serverId &&
    tab.checkout === source.checkout &&
    tab.checkoutCreated === source.checkoutCreated
  )
}

export function registeredMoves({ info, routes }, source, navigation, [from, to]) {
  const rows = related(navigation, source, from, to)
  const expected = [...routes.values()].filter(
    (route) =>
      route.serverId === source.serverId &&
      route.path &&
      (under(route.path, from) || under(route.path, to))
  )
  if (rows.length !== expected.length || rows.length > 64) return undefined
  if (!rows.length) return []
  const fresh = projectNavigation(info, navigation).routes
  const moves = []
  for (const pane of rows) {
    const id = "file:" + pane.id
    const tab = routes.get(id)
    if (
      !validId(pane.id) ||
      !activeOwner(pane, source) ||
      !sameOwner(source, tab) ||
      !isDeepStrictEqual(tab, fresh.get(id))
    )
      return undefined
    if (tab.path !== pane.resourceId || !under(tab.path, from)) return undefined
    moves.push({ id, tab: { ...tab }, title: pane.title, path: to + tab.path.slice(from.length) })
  }
  return moves.toSorted((a, b) => a.id.localeCompare(b.id))
}

export async function followPanes(moves, operation, context) {
  const { info, source, get, write, currentOwner } = context
  const [from, to] = operation.paths
  const expected = new Map(moves.map(({ id, tab, title }) => [id, { tab, title }]))
  for (const { id, tab, path } of moves) {
    const title = basename(path)
    const endpoint =
      "workspaces/" + encodeURIComponent(tab.workspaceId) + "/panes/" + encodeURIComponent(tab.pane)
    const patch = { resourceId: path, title }
    const receipt = await write("PATCH", endpoint, patch)
    const next = { ...tab, path }
    expected.set(id, { tab: next, title })
    const navigation = await get("navigation")
    const workspace = navigation.workspaces.find((w) => w.id === source.workspaceId)
    if (
      !workspace ||
      receipt?.title !== title ||
      !isDeepStrictEqual(documentRoute(receipt, workspace, navigation.checkouts), next)
    )
      return false
    const fresh = projectNavigation(info, navigation).routes
    const rows = related(navigation, source, from, to)
    if (rows.length !== moves.length) return false
    for (const [key, match] of expected) {
      if (!isDeepStrictEqual(fresh.get(key), match.tab)) return false
      const row = rows.find((p) => p.id === match.tab.pane)
      if (!activeOwner(row, source) || row.title !== match.title) return false
    }
    if (!currentOwner(navigation, expected)) return false
  }
  return true
}
