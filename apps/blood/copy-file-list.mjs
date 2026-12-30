import { basename, isAbsolute, resolve, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { projectDetails } from "./details.mjs"
import { containingCheckout } from "./documents.mjs"
import { localFolder } from "./launch-project.mjs"
import { validId } from "./records.mjs"
import { activeOwner, under } from "./rename-panes.mjs"
import { projectNavigation } from "./workspaces.mjs"

const selectionLimit = 1024
const tree = /^tree:\d{1,4}$/

export async function verifiedFiles(context, input) {
  try {
    const request = readRequest(input)
    if (!request) return undefined

    const { root, ids } = request
    const selection = context.inspector.listedSelection(root, ids)
    if (!selection || !current(context, selection)) return undefined

    const latest = await context.get("navigation")
    if (!freshSnapshot(context, latest)) return undefined
    const fresh = projectNavigation(context.info, latest).routes
    if (!registered(selection, fresh)) return undefined
    if (!ownsSelection(context, latest, fresh, root, selection)) return undefined
    if (!current(context, selection)) return undefined

    return selection.entries.map((entry) => entry.path)
  } catch {
    return undefined
  }
}

function readRequest(input) {
  if (!input || typeof input !== "object") return undefined
  const prototype = Object.getPrototypeOf(input)
  if (prototype !== Object.prototype && prototype !== null) return undefined
  if (Reflect.ownKeys(input).length !== 2) return undefined

  const root = Object.getOwnPropertyDescriptor(input, "root")?.value
  const rows = Object.getOwnPropertyDescriptor(input, "ids")?.value
  if (typeof root !== "string" || !tree.test(root)) return undefined
  if (!Array.isArray(rows) || !rows.length || rows.length > selectionLimit) return undefined
  if (Reflect.ownKeys(rows).length !== rows.length + 1) return undefined

  const ids = new Set()
  for (let index = 0; index < rows.length; index++) {
    const id = Object.getOwnPropertyDescriptor(rows, index)?.value
    if (!entryId(id) || id === root || ids.has(id)) return undefined
    ids.add(id)
  }
  return { root, ids }
}

function entryId(id) {
  if (typeof id !== "string") return false
  if (id.startsWith("file:")) return validId(id.slice(5))
  return /^(?:tree|preview):\d{1,4}$/.test(id)
}

function current({ info, routes }, selection) {
  if (info.kind !== "local" || info.id !== selection.source.serverId) return false
  return registered(selection, routes) && selection.current()
}

function registered({ source, entries }, routes) {
  if (!isDeepStrictEqual(source, routes.get(source.id))) return false
  return entries.every(({ id, tab }) => !tab || isDeepStrictEqual(tab, routes.get(id)))
}

function freshSnapshot({ info, navigation }, latest) {
  if (latest.deleted !== undefined || latest.hasMore || latest.hasNewer) return false
  if (latest.serverId !== undefined && latest.serverId !== info.id) return false
  if (latest.machineId !== undefined && latest.machineId !== info.machineId) return false
  const cursor = navigation?.eventCursor ?? 0
  return Number.isSafeInteger(latest.eventCursor) && latest.eventCursor >= cursor
}

function ownsSelection(context, latest, fresh, root, { source, entries }) {
  const owner = context.inspector.owner(root, fresh)
  if (!source.path) {
    owner.session = source.id
    owner.sessionCreated = source.createdAt
  }
  projectDetails(owner, latest)

  const workspace = latest.workspaces.find((row) => row.id === source.workspaceId)
  const checkout = latest.checkouts.find((row) => row.id === source.checkout)
  if (!activeRegistration(context, latest, source, workspace, checkout)) return false

  const paths = new Map()
  for (const { id, path, tab } of entries) {
    if (!path.startsWith(source.root + sep) || resolve(path) !== path) return false
    if (!path.isWellFormed() || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path)) return false
    if (containingCheckout(path, workspace, latest.checkouts) !== checkout) return false
    if (tab && (tab.id !== id || tab.path !== path || !sameRoot(tab, source))) return false
    const key = pathKey(path)
    if (paths.has(key)) return false
    paths.set(key, tab)
  }
  if (otherOwner(latest, checkout, paths)) return false
  return matchesPanes(context.routes, latest, source, paths)
}

function activeRegistration({ info, navigation }, latest, source, workspace, checkout) {
  const project = latest.projects.find((row) => row.id === source.projectId)
  const folder = localFolder(latest.projects, info.id, project.id, project.isScratch === true)
  const location = project.locations.find((row) => row.serverId === info.id)
  const pane = latest.panes.find((row) => row.id === source.pane)
  const owners = [project, location, workspace, checkout, pane]
  if (!source.path) owners.push(latest.sessions.find((row) => row.id === source.id))
  if (!owners.every((row) => active(row, info, source))) return false
  if (!matchesLocation(folder, checkout)) return false

  const initial = navigation?.projects.find((row) => row.id === project.id)
  if (!initial) return true
  const previous = initial.locations?.find((row) => row.serverId === info.id)
  return (
    initial.createdAt === project.createdAt &&
    previous?.id === location.id &&
    previous.createdAt === location.createdAt &&
    previous.folderPath === location.folderPath
  )
}

function active(row, info, source) {
  return (
    activeOwner(row, source) &&
    typeof row.createdAt === "string" &&
    row.createdAt.trim() !== "" &&
    (row.machineId === undefined || row.machineId === info.machineId) &&
    !row.hidden &&
    !row.isHidden &&
    !row.missing &&
    !row.isMissing
  )
}

function matchesLocation(folder, checkout) {
  if (checkout.worktreeId == null)
    return checkout.worktreeName == null && folder.path === checkout.path
  return (
    validId(checkout.worktreeId) &&
    checkout.worktreeName === basename(checkout.path) &&
    pathKey(folder.path) !== pathKey(checkout.path)
  )
}

function sameRoot(tab, source) {
  return (
    tab.serverId === source.serverId &&
    tab.projectId === source.projectId &&
    tab.workspaceId === source.workspaceId &&
    tab.workspaceCreated === source.workspaceCreated &&
    tab.checkout === source.checkout &&
    tab.checkoutCreated === source.checkoutCreated &&
    tab.root === source.root
  )
}

function pathKey(path) {
  return resolve(path).normalize("NFC").toLowerCase()
}

function otherOwner(latest, checkout, paths) {
  const base = pathKey(checkout.path)
  function overlaps(row, path) {
    if (row.serverId !== checkout.serverId || typeof path !== "string" || !isAbsolute(path))
      return false
    const root = pathKey(path)
    if (root === base) return path !== checkout.path || row.projectId !== checkout.projectId
    if (!under(root, base)) return false
    for (const target of paths.keys()) if (under(target, root) || under(root, target)) return true
    return false
  }

  return (
    latest.checkouts.some((row) => row.retiredAt == null && overlaps(row, row.path)) ||
    latest.workspaces.some((row) => !row.isArchived && overlaps(row, row.rootDirectory)) ||
    latest.projects.some((row) =>
      row.locations?.some((location) => overlaps(location, location.folderPath))
    )
  )
}

function matchesPanes(routes, latest, source, paths) {
  for (const [id, route] of routes) {
    if (!route.path || route.serverId !== source.serverId) continue
    const key = pathKey(route.path)
    if (paths.has(key) && paths.get(key)?.id !== id) return false
  }
  for (const pane of latest.panes) {
    if (pane.paneType !== "file" && pane.resourceKind !== "file") continue
    if (typeof pane.resourceId !== "string" || !isAbsolute(pane.resourceId)) continue
    const key = pathKey(pane.resourceId)
    if (!paths.has(key)) continue
    const expected = paths.get(key)
    if (!expected || expected.pane !== pane.id || !activeOwner(pane, source)) return false
  }
  return true
}
