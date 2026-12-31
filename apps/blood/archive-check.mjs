import { lstatSync } from "node:fs"
import { dirname, relative, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { archiveScope } from "./archive-scope.mjs"
import { checkoutIdentity } from "./delivery-rules.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { display, unique } from "./workspaces.mjs"

export function ensure(condition) {
  if (!condition) throw new Error("Workspace change unavailable")
}

function index(rows) {
  return new Map(unique(rows ?? []).map((row) => [row.id, row]))
}

export function archiveTargets(info, listing) {
  const sessions = Map.groupBy(listing.sessions ?? [], (session) => session?.workspaceId)
  const panes = Map.groupBy(listing.panes ?? [], (pane) => pane?.workspaceId)
  const workspaces = index(listing.workspaces)
  const projects = index(listing.projects)
  const checkouts = index(listing.checkouts)
  return (id) => {
    const row = workspaces.get(id)
    if (
      !row ||
      row.serverId !== info.id ||
      !row.createdAt ||
      !row.name ||
      row.name !== display(row.name)
    )
      return undefined
    const project = projects.get(row.projectId)
    const checkout = checkouts.get(row.defaultCheckoutId)
    if (
      !project?.createdAt ||
      project.isBot ||
      !checkout?.createdAt ||
      checkout.serverId !== info.id ||
      checkout.projectId !== project.id
    )
      return undefined
    if (!Array.isArray(project.locations)) return undefined
    const place = unique(project.locations, "serverId").find((x) => x.serverId === info.id)
    if (!place?.createdAt || !place.folderPath) return undefined
    const owner = {
      id: row.id,
      serverId: row.serverId,
      projectId: project.id,
      createdAt: row.createdAt,
      projectCreated: project.createdAt,
      location: place.id,
      folder: place.folderPath,
      locationCreated: place.createdAt,
      main: row.mainSessionId
    }
    const supported =
      row.rootDirectory === checkout.path &&
      (checkout.worktreeId
        ? checkout.path !== place.folderPath
        : checkout.path === place.folderPath) &&
      (sessions.get(id) ?? []).every(
        (session) => session.checkoutId === checkout.id && session.cwd === checkout.path
      ) &&
      (panes.get(id) ?? []).every(
        (pane) => pane.checkoutId === undefined || pane.checkoutId === checkout.id
      )
    return {
      owner,
      supported,
      archived: row.isArchived,
      archivedAt: row.archivedAt,
      checkout: {
        id: checkout.id,
        path: checkout.path,
        createdAt: checkout.createdAt,
        worktreeId: checkout.worktreeId,
        worktreeName: checkout.worktreeName,
        retiredAt: checkout.retiredAt
      },
      name: row.name,
      project: display(project.name),
      cursor: listing.eventCursor
    }
  }
}

export function registrationMatches(before, current) {
  if (!current || !Number.isSafeInteger(current.cursor) || current.cursor < before.cursor)
    return false
  return (
    isDeepStrictEqual(before.owner, current.owner) &&
    isDeepStrictEqual(before.checkout, current.checkout) &&
    before.archived === current.archived &&
    before.archivedAt === current.archivedAt &&
    before.project === current.project
  )
}

function outside(parent, path) {
  const how = relative(parent, path)
  return how === ".." || how.startsWith(".." + sep)
}

function vacant(path) {
  try {
    lstatSync(path)
  } catch (error) {
    if (error.code === "ENOENT") return checkoutIdentity(dirname(path))
  }
  throw new Error("Worktree location not vacant")
}

export function archiveTree(scope, target, rows) {
  ensure(Array.isArray(rows))
  const local = rows.filter((r) => r.serverId === scope.serverId)
  const matching = local.filter((r) => r.path === scope.root)
  if (!scope.worktree) {
    ensure(matching.length === 0)
    return undefined
  }
  const named = local.filter(
    (r) => r.id === scope.worktree || r.name === target.checkout.worktreeName
  )
  if (scope.archived && !matching.length) {
    ensure(!named.length)
    return undefined
  }
  ensure(matching.length === 1 && named.length === 1 && matching[0] === named[0])
  const [record] = matching
  ensure(record.projectId === scope.projectId && record.id === scope.worktree)
  ensure(record.name === target.checkout.worktreeName && record.createdAt && record.branch)
  return record
}

function folders(repo, scope, target, record) {
  const project = checkoutIdentity(target.owner.folder)
  if (!scope.worktree) return { project }
  ensure(outside(scope.root, repo) && outside(scope.root, target.owner.folder))
  if (!record) return { project, parent: vacant(scope.root) }
  return { project, root: checkoutIdentity(scope.root), record }
}

export async function checkArchive({ info, repo, get, remoteStorage }, target, request) {
  const listing = await get("navigation")
  const { id, name, archived } = request
  const current = archiveTargets(info, listing)(id)
  ensure(registrationMatches(target, current))
  const scope = archiveScope(info, listing, id, archived)
  ensure(scope.name === name && scope.sessionIds.length <= 64)
  const trees = await get("projects/" + encodeURIComponent(scope.projectId) + "/worktrees")
  const record = archiveTree(scope, current, trees)
  let storage,
    latest = listing
  if (relayProfile(info)) {
    storage = await remoteStorage(scope, current, record)
    latest = await get("navigation")
    ensure(registrationMatches(current, archiveTargets(info, latest)(id)))
    ensure(isDeepStrictEqual(scope, archiveScope(info, latest, id, archived)))
  } else storage = folders(repo, scope, current, record)
  return {
    scope,
    storage,
    cursor: latest.eventCursor,
    workspace: latest.workspaces.find((w) => w.id === id)
  }
}

export async function checkIdle(scope, write) {
  if (scope.archived) return
  for (const id of scope.sessionIds) {
    const result = await write("POST", "sessions/wait", {
      ids: [id],
      until: ["idle"],
      timeoutMs: 0
    })
    ensure(
      result?.timedOut === false && Array.isArray(result.sessions) && result.sessions.length === 1
    )
    const [row] = result.sessions
    ensure(
      row.id === id &&
        ["idle", "unread"].includes(row.sidebarState) &&
        row.actionRequiredKind == null &&
        row.pendingQuestion == null
    )
  }
}
