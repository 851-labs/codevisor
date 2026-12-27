import { hash } from "node:crypto"
import { posix } from "node:path"

import { validId } from "./records.mjs"
import { display, unique } from "./workspaces.mjs"

export function archiveScope(info, navigation, id, archived) {
  verifySnapshot(info, navigation)
  const workspace = localWorkspace(navigation.workspaces, info.id, id, archived)
  const { project, location } = localProject(navigation.projects, workspace)
  const checkout = defaultCheckout(navigation, workspace, location)

  const sessions = assigned(navigation.sessions, workspace)
  const panes = assigned(navigation.panes, workspace)
  verifySessions(sessions, workspace, checkout)
  verifyPanes(panes, sessions, workspace, checkout, navigation.checkouts)
  verifyIsolation(navigation, workspace, sessions, panes)

  return {
    id,
    name: workspace.name,
    serverId: workspace.serverId,
    projectId: project.id,
    createdAt: workspace.createdAt,
    root: checkout.path,
    checkout: checkout.id,
    worktree: checkout.worktreeId ?? "",
    archived,
    sessionIds: sessions.map((session) => session.id),
    identity: identity(info, project, location, workspace, checkout, sessions, panes)
  }
}

function ensure(condition) {
  if (!condition) throw new Error("Workspace archive unavailable")
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function off(value) {
  return value === undefined || value === false
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function exact(rows, id, key = "id") {
  ensure(validId(id))
  const matches = rows.filter((row) => sameId(row[key], id))
  ensure(matches.length === 1)
  ensure(matches[0][key] === id)
  return matches[0]
}

function verifySnapshot(info, navigation) {
  ensure(info?.kind === "local")
  ensure(validId(info.id))
  ensure(validId(info.machineId))
  ensure(ordinary(info))
  ensure(Number.isSafeInteger(navigation?.eventCursor))
  ensure(navigation.eventCursor >= 0)
  ensure(navigation.deleted === undefined)
  for (const key of ["workspaces", "projects", "checkouts", "sessions", "panes"]) {
    verifyRows(navigation[key])
  }
}

function verifyRows(rows) {
  ensure(Array.isArray(rows))
  for (const row of rows) {
    ensure(record(row))
    ensure(validId(row.id))
  }
}

function assigned(rows, workspace) {
  const members = rows.filter((row) => sameId(row.workspaceId, workspace.id))
  const distinct = new Set(unique(rows))
  for (const row of members) {
    ensure(distinct.has(row))
    ensure(row.workspaceId === workspace.id)
    verifyRecord(row)
  }
  return members.toSorted((a, b) => (a.id < b.id ? -1 : 1))
}

const timestampLimit = 64
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const date = timestamp.exec(value)?.[1]
  if (!date || !Number.isFinite(Date.parse(value))) return false
  return new Date(date).toISOString().startsWith(date)
}

function verifyTime(row, value) {
  ensure(validTime(value))
  ensure(Date.parse(value) >= Date.parse(row.createdAt))
}

function exactName(value) {
  return typeof value === "string" && value.length > 0 && display(value) === value
}

function directory(path) {
  return (
    typeof path === "string" &&
    posix.isAbsolute(path) &&
    !path.endsWith("/") &&
    !/[\p{Cc}\p{Cs}]/u.test(path) &&
    posix.normalize(path) === path
  )
}

const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i

function ordinary(row) {
  if (!off(row.isBot) || row.botId != null || row.latestBotMessage != null) return false
  if (!off(row.isRunner) || !off(row.isSandbox) || row.sandboxId != null) return false
  if (row.enabled !== undefined && row.enabled !== true) return false
  if (!off(row.disabled) || !off(row.blocked) || row.deletedAt != null) return false
  if (row.labels === undefined) return true
  if (!record(row.labels)) return false
  return Object.entries(row.labels).every(
    ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
  )
}

function userOwned(row) {
  return (
    (row.createdBy === undefined || row.createdBy === "user") &&
    row.createdByAgentId == null &&
    row.createdByAgentMachineId == null &&
    row.forkedFromAgentId == null &&
    row.forkedFromAgentMachineId == null &&
    off(row.isDetached)
  )
}

function verifyRecord(row) {
  ensure(ordinary(row))
  ensure(userOwned(row))
  ensure(validTime(row.createdAt))
  if (row.updatedAt !== undefined) verifyTime(row, row.updatedAt)
}

function unarchived(row) {
  return off(row.isArchived) && row.archivedAt == null
}

function owned(row, workspace) {
  return row.projectId === workspace.projectId && row.serverId === workspace.serverId
}

function localWorkspace(rows, server, id, archived) {
  const workspace = exact(rows, id)
  verifyRecord(workspace)
  ensure(workspace.serverId === server)
  ensure(exactName(workspace.name))
  ensure(exactName(workspace.handle))
  ensure(typeof workspace.hasCustomName === "boolean")
  ensure(typeof archived === "boolean")
  ensure(workspace.isArchived === archived)
  if (archived) verifyTime(workspace, workspace.archivedAt)
  else ensure(workspace.archivedAt == null)
  return workspace
}

function localProject(projects, workspace) {
  const project = exact(projects, workspace.projectId)
  verifyRecord(project)
  ensure(unarchived(project))
  ensure(project.origin === "codevisor")
  ensure(exactName(project.name))
  if (project.serverId !== undefined) ensure(project.serverId === workspace.serverId)

  verifyRows(project.locations)
  const location = exact(project.locations, workspace.serverId, "serverId")
  ensure(exact(project.locations, location.id) === location)
  verifyRecord(location)
  ensure(unarchived(location))
  ensure(owned(location, workspace))
  ensure(directory(location.folderPath))
  return { project, location }
}

function defaultCheckout(navigation, workspace, location) {
  const checkout = exact(navigation.checkouts, workspace.defaultCheckoutId)
  verifyRecord(checkout)
  ensure(unarchived(checkout))
  ensure(owned(checkout, workspace))
  ensure(directory(checkout.path))
  ensure(checkout.path === workspace.rootDirectory)
  verifyPlace(checkout, location, workspace.isArchived)
  ensure(!navigation.checkouts.some((other) => conflicts(other, checkout)))
  if (checkout.worktreeId) verifyWorktreeOwners(navigation, workspace, checkout)
  return checkout
}

function verifyPlace(checkout, location, archived) {
  if (checkout.worktreeId === undefined) {
    ensure(checkout.worktreeName === undefined)
    ensure(checkout.retiredAt === undefined)
    ensure(checkout.path === location.folderPath)
    return
  }

  ensure(validId(checkout.worktreeId))
  ensure(location.isGitRepository !== false)
  ensure(checkout.path !== location.folderPath)
  ensure(checkout.worktreeName === posix.basename(checkout.path))
  if (checkout.retiredAt === undefined) return
  ensure(archived)
  verifyTime(checkout, checkout.retiredAt)
}

function conflicts(other, checkout) {
  if (other === checkout || !sameId(other.serverId, checkout.serverId)) return false
  if (checkout.worktreeId && sameId(other.worktreeId, checkout.worktreeId)) return true
  if (validTime(other.retiredAt)) return false
  if (other.path === checkout.path) return true
  return (
    checkout.worktreeName !== undefined &&
    sameId(other.projectId, checkout.projectId) &&
    other.worktreeName === checkout.worktreeName
  )
}

function verifyWorktreeOwners({ workspaces, sessions, panes }, workspace, checkout) {
  const sharesDefault = (row) => row !== workspace && sameId(row.defaultCheckoutId, checkout.id)
  const sharesCheckout = (row) =>
    row.workspaceId !== workspace.id && sameId(row.checkoutId, checkout.id)
  ensure(!workspaces.some(sharesDefault))
  ensure(!sessions.some(sharesCheckout))
  ensure(!panes.some(sharesCheckout))
}

function verifySessions(sessions, workspace, checkout) {
  if (workspace.mainSessionId !== undefined) exact(sessions, workspace.mainSessionId)
  for (const session of sessions) {
    ensure(owned(session, workspace))
    ensure(session.origin === "codevisor")
    ensure(session.checkoutId === checkout.id)
    ensure(session.cwd === checkout.path)
    ensure(session.worktreeName === checkout.worktreeName)
    ensure(validId(session.harnessId))
    if (session.harnessAccountId !== undefined) ensure(validId(session.harnessAccountId))
    if (session.agentSessionId) ensure(validId(session.agentSessionId))
    if (session.sidebarStateChangedAt !== undefined)
      ensure(validTime(session.sidebarStateChangedAt))
    verifySessionState(session, workspace)
  }
}

function verifySessionState(session, workspace) {
  if (workspace.isArchived) {
    ensure(session.isArchived === true)
    ensure(session.archivedAt === workspace.archivedAt)
    verifyTime(session, session.archivedAt)
    return
  }

  ensure(unarchived(session))
  ensure(["idle", "unread"].includes(session.sidebarState))
  ensure(session.workingStartedAt == null)
  ensure(off(session.talkingToAgent))
  ensure(off(session.hasUnreadError))
  ensure(session.lastTurnFailure == null)
  ensure(off(session.actionRequired))
  ensure(session.actionRequiredKind == null)
  ensure(off(session.pendingPlanApproval))
  ensure(session.pendingQuestion == null)
  ensure(session.autoResume == null)
  ensure(session.updateGate == null)
  ensure(off(session.queued))
  ensure(emptyQueue(session.promptQueue))
  ensure(emptyQueue(session.queue))
}

function emptyQueue(queue) {
  return queue === undefined || (Array.isArray(queue) && queue.length === 0)
}

function verifyPanes(panes, sessions, workspace, checkout, checkouts) {
  const chats = new Set(sessions.map((row) => row.id))
  const resources = panes.filter((pane) => pane.resourceId !== undefined)
  const keys = resources.map((pane) => pane.resourceId)
  ensure(new Set(keys).size === keys.length)

  for (const pane of panes) {
    ensure(unarchived(pane))
    ensure(pane.providerId === "codevisor")
    ensure(Number.isSafeInteger(pane.revision))
    ensure(pane.revision > 0)
    if (pane.resourceServerId !== undefined) ensure(pane.resourceServerId === workspace.serverId)
    if (pane.checkoutId !== undefined) ensure(pane.checkoutId === checkout.id)
    verifyResource(pane, chats, checkout, checkouts, workspace.isArchived)
  }
}

function verifyResource(pane, chats, checkout, checkouts, archived) {
  const { paneType, resourceKind, resourceId } = pane
  if (paneType === "terminal") return verifyTerminal(pane, archived)
  if (paneType === "file" || paneType === "markdown") {
    ensure(resourceKind === "file")
    ensure(directory(resourceId))
    ensure(resourceId.startsWith(checkout.path + "/"))
    ensure(!checkouts.some((other) => nestedCheckout(other, checkout, resourceId)))
    return
  }
  if (paneType === "chat" && resourceKind === "session") {
    ensure(chats.has(resourceId))
    return
  }
  ensure(["chat", "browser", "review", "new-tab", "newTab"].includes(paneType))
  ensure(resourceKind === undefined)
  ensure(resourceId === undefined)
}

function nestedCheckout(other, checkout, path) {
  return (
    other.serverId === checkout.serverId &&
    other.retiredAt == null &&
    other.path.startsWith(checkout.path + "/") &&
    path.startsWith(other.path + "/")
  )
}

function verifyTerminal(pane, archived) {
  ensure(pane.resourceKind === "terminal")
  ensure(validId(pane.resourceId))
  if (!archived && pane.terminalActivity !== undefined)
    ensure(["idle", "done"].includes(pane.terminalActivity))
  if (pane.metadata === undefined) return

  try {
    ensure(typeof pane.metadata === "string")
    const metadata = JSON.parse(pane.metadata)
    ensure(record(metadata))
    ensure(off(metadata.attachOnly))
    ensure(metadata.ownerChatSessionId == null)
  } catch {
    ensure(false)
  }
}

function runtimeKeys(session) {
  const keys = [session.id, session.agentSessionId].filter(validId)
  return [...new Set(keys.map((key) => key.toLowerCase()))]
}

function verifyIsolation(navigation, workspace, sessions, panes) {
  const ids = new Set(sessions.map((row) => row.id.toLowerCase()))
  const belongs = (id) => validId(id) && ids.has(id.toLowerCase())
  const shells = panes.filter((pane) => pane.paneType === "terminal")
  const keys = [...sessions.flatMap(runtimeKeys), ...shells.map((p) => p.resourceId.toLowerCase())]
  const runtime = new Set(keys)
  ensure(runtime.size === keys.length)

  for (const row of navigation.workspaces) {
    if (row !== workspace) ensure(!belongs(row.mainSessionId))
  }
  for (const row of navigation.sessions) {
    if (row.isDetached !== true) ensure(!belongs(row.createdByAgentId))
    if (row.workspaceId === workspace.id) continue
    ensure(!runtimeKeys(row).some((key) => runtime.has(key)))
  }
  for (const pane of navigation.panes) {
    if (pane.workspaceId === workspace.id || typeof pane.resourceId !== "string") continue
    const [key] = pane.resourceId.toLowerCase().split(":", 1)
    ensure(!runtime.has(key))
  }
}

function identity(info, project, location, workspace, checkout, sessions, panes) {
  const binding = {
    machine: [info.machineId, info.name],
    project: [
      ...version(project),
      project.name,
      project.repoKey,
      project.repoUrl,
      project.isScratch
    ],
    location: [...version(location), location.folderPath, location.isGitRepository],
    workspace: [
      ...version(workspace),
      workspace.handle,
      workspace.hasCustomName,
      workspace.mainSessionId,
      workspace.archivedAt
    ],
    checkout: [...version(checkout), checkout.worktreeName, checkout.retiredAt],
    sessions: sessions.map(sessionIdentity),
    panes: panes.map(paneIdentity)
  }
  return hash("sha256", JSON.stringify(binding))
}

function version(row) {
  return [row.id, row.createdAt, row.updatedAt, row.createdBy]
}

function sessionIdentity(session) {
  return [
    ...version(session),
    session.title,
    session.agentSessionId,
    session.harnessId,
    session.harnessAccountId,
    session.sidebarState,
    session.sidebarStateChangedAt,
    session.latestAttentionSequence
  ]
}

function paneIdentity(pane) {
  return [
    ...version(pane),
    pane.revision,
    pane.position,
    pane.paneType,
    pane.title,
    pane.resourceKind,
    pane.resourceId,
    pane.resourceServerId,
    pane.checkoutId,
    pane.metadata,
    pane.terminalActivity
  ]
}
