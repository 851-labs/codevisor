import { basename } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { localCheckout } from "./documents.mjs"
import { localFolder, verifyProject } from "./launch-project.mjs"
import { validId } from "./records.mjs"
import { assignedSandbox } from "./remote-checkout.mjs"

export function sideDestination(server, navigation, workspaceId, endpoint) {
  verifySnapshot(navigation)
  const workspace = activeWorkspace(
    navigation.workspaces,
    server,
    workspaceId,
    assignedSandbox(endpoint)
  )
  const checkout = defaultCheckout(navigation.checkouts, workspace)
  const main = mainSession(navigation.sessions, workspace, checkout)
  const pane = mainPane(navigation.panes, main, checkout)
  const project = localProject(navigation, checkout, endpoint)

  return {
    server,
    workspace: workspace.id,
    workspaceCreated: workspace.createdAt,
    handle: workspace.handle,
    main: main.id,
    mainCreated: main.createdAt,
    mainPane: pane.id,
    mainPaneCreated: pane.createdAt,
    checkout: checkout.id,
    checkoutCreated: checkout.createdAt,
    ...project
  }
}

export async function verifySideDestination(destination, navigation, get) {
  const current = sideDestination(
    destination.server,
    navigation,
    destination.workspace,
    destination.identity
  )
  if (!isDeepStrictEqual(current, destination)) throw new Error("Side chat destination changed")
  if (!current.worktree) return undefined

  const rows = await get("projects/" + encodeURIComponent(current.project) + "/worktrees")
  const verified = verifyRegistration(current.worktree, rows)
  verifyProject(current, navigation.projects)
  return verified
}

function ensure(condition) {
  if (!condition) throw new Error("Side chat destination unavailable")
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function nonempty(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function verifySnapshot(navigation) {
  ensure(Number.isSafeInteger(navigation?.eventCursor))
  ensure(navigation.eventCursor >= 0)
  ensure(navigation.deleted === undefined)
  for (const table of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    const rows = navigation[table]
    ensure(Array.isArray(rows))
    ensure(rows.every((row) => record(row) && nonempty(row.id)))
  }
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function foreign(row, server) {
  return validId(row.serverId) && !sameId(row.serverId, server)
}

function compatible(value, expected) {
  return value === undefined || value === expected
}

function only(rows, matches) {
  const candidates = rows.filter(matches)
  ensure(candidates.length === 1)
  return candidates[0]
}

function exact(rows, id) {
  ensure(validId(id))
  const row = only(rows, (item) => sameId(item.id, id))
  ensure(row.id === id)
  return row
}

const timestampLimit = 64
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const day = timestamp.exec(value)?.[1]
  if (!day || !Number.isFinite(Date.parse(value))) return false
  return new Date(day).toISOString().startsWith(day)
}

const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i

function ordinaryLabels(labels) {
  if (labels === undefined) return true
  if (!record(labels)) return false
  return Object.entries(labels).every(
    ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
  )
}

function available(row) {
  return (
    compatible(row.enabled, true) &&
    compatible(row.disabled, false) &&
    compatible(row.blocked, false) &&
    compatible(row.isArchived, false) &&
    row.archivedAt == null &&
    row.deletedAt == null &&
    row.retiredAt == null
  )
}

function userOwned(row) {
  return (
    compatible(row.createdBy, "user") &&
    row.createdByAgentId == null &&
    row.createdByAgentMachineId == null &&
    compatible(row.isDetached, false)
  )
}

function verifyOrdinary(row) {
  ensure(validTime(row.createdAt))
  ensure(available(row))
  ensure(userOwned(row))
  ensure(ordinaryLabels(row.labels))
  ensure(compatible(row.isBot, false))
  ensure(row.botId == null)
  ensure(row.latestBotMessage == null)
  ensure(compatible(row.isRunner, false))
  ensure(compatible(row.isSandbox, false))
  ensure(row.sandboxId == null)
}

function activeWorkspace(rows, server, id, sandbox) {
  ensure(validId(server))
  const workspace = exact(rows, id)
  ensure(id === id.toLowerCase())
  if (sandbox) {
    ensure(
      sandbox.machineId === server &&
        sandbox.workspaceId === id &&
        sandbox.remoteProjectId === workspace.projectId
    )
  }
  verifyOrdinary(workspace)
  ensure(workspace.isArchived === false)
  ensure(workspace.serverId === server)
  if (workspace.handle !== undefined) ensure(nonempty(workspace.handle))
  ensure(validId(workspace.projectId))
  ensure(validId(workspace.mainSessionId))
  ensure(only(rows, (row) => sameId(row.mainSessionId, workspace.mainSessionId)) === workspace)
  return workspace
}

function defaultCheckout(rows, workspace) {
  const checkout = localCheckout(workspace, rows, workspace.defaultCheckoutId)
  ensure(checkout)
  verifyOrdinary(checkout)
  ensure(checkout.path === workspace.rootDirectory)
  ensure(checkout.path.isWellFormed())
  verifyCheckoutLinks(workspace, checkout)
  ensure(only(rows, (row) => claimsCheckout(row, checkout)) === checkout)
  return checkout
}

function verifyCheckoutLinks(row, checkout) {
  ensure(compatible(row.checkoutId, checkout.id))
  ensure(compatible(row.worktreeId, checkout.worktreeId))
  ensure(compatible(row.worktreeName, checkout.worktreeName))
}

function claimsCheckout(row, checkout) {
  if (foreign(row, checkout.serverId)) return false
  if (validTime(row.retiredAt)) return false
  if (row.path === checkout.path) return true
  if (!validId(checkout.worktreeId)) return false
  if (sameId(row.worktreeId, checkout.worktreeId)) return true
  if (row.worktreeName !== checkout.worktreeName) return false
  return !validId(row.projectId) || sameId(row.projectId, checkout.projectId)
}

function mainSession(sessions, workspace, checkout) {
  const main = exact(sessions, workspace.mainSessionId)
  verifyOrdinary(main)
  ensure(main.origin === "codevisor")
  ensure(main.workspaceId === workspace.id)
  ensure(main.projectId === workspace.projectId)
  ensure(main.serverId === workspace.serverId)
  ensure(main.checkoutId === checkout.id)
  ensure(main.cwd === checkout.path)
  ensure(main.worktreeName === checkout.worktreeName)
  ensure(compatible(main.worktreeId, checkout.worktreeId))
  verifyFork(main)
  return main
}

function verifyFork(main) {
  const { forkedFromAgentId, forkedFromAgentMachineId } = main
  if (forkedFromAgentId == null && forkedFromAgentMachineId == null) return
  ensure(main.createdBy === "user")
  ensure(validId(forkedFromAgentId))
  ensure(!sameId(forkedFromAgentId, main.id))
  ensure(forkedFromAgentMachineId === main.serverId)
}

function mainPane(panes, main, checkout) {
  const pane = only(panes, (row) => claimsSession(row, main.id))
  ensure(exact(panes, pane.id) === pane)
  verifyOrdinary(pane)
  ensure(pane.workspaceId === main.workspaceId)
  ensure(pane.providerId === "codevisor")
  ensure(pane.paneType === "chat")
  ensure(pane.resourceKind === "session")
  ensure(pane.resourceId === main.id)
  ensure(compatible(pane.resourceServerId, main.serverId))
  ensure(compatible(pane.serverId, main.serverId))
  ensure(compatible(pane.projectId, main.projectId))
  verifyCheckoutLinks(pane, checkout)
  return pane
}

function claimsSession(row, id) {
  const chat = row.resourceKind === "session" || row.paneType === "chat"
  return chat && sameId(row.resourceId, id)
}

function localProject({ projects, checkouts }, checkout, endpoint) {
  const { projectId, serverId } = checkout
  const project = exact(projects, projectId)
  verifyOrdinary(project)
  ensure(compatible(project.serverId, serverId))
  ensure(["codevisor", "herdman", "imported"].includes(project.origin))
  ensure(compatible(project.isCloning, false))
  ensure(compatible(project.cloning, false))

  const folder = localFolder(projects, serverId, projectId, project.isScratch === true)
  const location = exact(project.locations, folder.location)
  verifyOrdinary(location)
  ensure(folder.path.isWellFormed())
  verifyLocation(projects, location, checkout)

  if (checkout.worktreeId !== undefined)
    return managedFolder(folder, location, checkout, checkouts, endpoint)
  ensure(checkout.worktreeName === undefined)
  ensure(checkout.path === folder.path)
  return { ...folder, identity: checkoutIdentity(folder.path, endpoint) }
}

function verifyLocation(projects, location, checkout) {
  const locations = projects.flatMap((project) => project.locations ?? [])
  const claim = only(locations, (row) => {
    ensure(record(row))
    if (sameId(row.id, location.id)) return true
    if (foreign(row, location.serverId)) return false
    if (sameId(row.projectId, location.projectId)) return true
    return row.folderPath === location.folderPath || row.folderPath === checkout.path
  })
  ensure(claim === location)
}

function managedFolder(folder, location, checkout, checkouts, endpoint) {
  const { path, serverId, projectId, worktreeId, worktreeName } = checkout
  ensure(!folder.scratch)
  ensure(compatible(location.isGitRepository, true))
  ensure(validId(worktreeId))
  ensure(nonempty(worktreeName))
  ensure(worktreeName === basename(path))
  ensure(path !== folder.path)
  verifySourceCheckout(checkouts, location)

  const identity = checkoutIdentity(path, endpoint)
  const sourceIdentity = checkoutIdentity(folder.path, endpoint)
  ensure(!isDeepStrictEqual(identity, sourceIdentity))
  return {
    ...folder,
    path,
    identity,
    source: folder.path,
    sourceIdentity,
    worktree: { id: worktreeId, name: worktreeName, path, serverId, projectId }
  }
}

function verifySourceCheckout(rows, location) {
  const local = rows.filter((row) => {
    if (foreign(row, location.serverId) || validTime(row.retiredAt)) return false
    return row.path === location.folderPath
  })
  if (!local.length) return

  ensure(local.length === 1)
  const [source] = local
  ensure(exact(rows, source.id) === source)
  ensure(source.retiredAt == null)
  ensure(source.projectId === location.projectId)
  ensure(source.serverId === location.serverId)
  ensure(source.worktreeId === undefined)
  ensure(source.worktreeName === undefined)
}

function verifyRegistration(expected, rows) {
  ensure(Array.isArray(rows))
  const registration = only(rows, (row) => {
    ensure(record(row))
    ensure(nonempty(row.id))
    if (sameId(row.id, expected.id)) return true
    if (foreign(row, expected.serverId)) return false
    return row.name === expected.name || row.path === expected.path
  })
  verifyOrdinary(registration)
  ensure(nonempty(registration.branch))
  for (const [key, value] of Object.entries(expected)) ensure(registration[key] === value)
  return { ...expected, createdAt: registration.createdAt, branch: registration.branch }
}
