import { posix } from "node:path"

import { botLabel } from "./bot-roster.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

const remoteLabel = /^codevisor-(?:sandbox|runner|restored-agent-session)(?:-|$)/i
const titleLimit = 4096
const tableLimit = 16_384

export function botDescendants(info, navigation, owner, homes = []) {
  if (!localOwner(info, owner) || !snapshot(info, navigation)) return new Map()

  const index = navigationIndex(info, navigation, owner, homes)
  const sessions = unique(navigation.sessions)
  const root = sessions.find((session) => session.id === owner.session)
  if (!matchesOwner(root, index, owner)) return new Map()

  const home = verifiedChat(index, root)
  if (!home) return new Map()
  return descendants(home, childrenByParent(index, sessions))
}

function localOwner(info, owner) {
  return (
    info?.kind === "local" &&
    validId(info.id) &&
    validId(info.machineId) &&
    owner?.server === info.id &&
    owner.machine === info.machineId &&
    owner.state === "active" &&
    owner.archivedAt === "" &&
    [owner.id, owner.session, owner.project, owner.workspace].every(validId) &&
    [owner.botCreated, owner.sessionCreated, owner.projectCreated, owner.workspaceCreated].every(
      stamp
    )
  )
}

function stamp(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function snapshot(info, navigation) {
  if (!visible(navigation) || !local(info, navigation)) return false
  if (navigation.deleted !== undefined || navigation.hasMore || navigation.hasNewer) return false
  const { projects, sessions, workspaces, panes = [], checkouts = [], eventCursor = 0 } = navigation
  if (!Number.isSafeInteger(eventCursor) || eventCursor < 0) return false
  return [projects, sessions, workspaces, panes, checkouts].every(
    (rows) => Array.isArray(rows) && rows.length <= tableLimit
  )
}

function matchesOwner(root, index, owner) {
  const project = index.projects.get(owner.project)
  const workspace = index.workspaces.get(owner.workspace)
  return (
    root?.projectId === owner.project &&
    root.workspaceId === owner.workspace &&
    !reference(root) &&
    project?.isBot === true &&
    !project.isScratch &&
    workspace?.mainSessionId === root.id
  )
}

function visible(row) {
  if (!publicSource(row)) return false
  return ![row, row.meta, row._meta, row.metadata].some(restricted)
}

function restricted(row) {
  return (
    row?.redacted ||
    row?.isRedacted ||
    row?.sensitive ||
    row?.isSensitive ||
    row?.confidential ||
    row?.isConfidential ||
    row?.stale ||
    row?.isStale
  )
}

function localLabels(labels) {
  if (labels == null) return true
  if (typeof labels !== "object" || Array.isArray(labels)) return false
  return Object.entries(labels).every(
    ([name, value]) => !remoteLabel.test(name) && typeof value === "string"
  )
}

function local(info, row) {
  if (row.isSandbox || row.isRunner || row.sandboxId != null || row.runnerId != null) return false
  if (!localLabels(row.labels)) return false
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
  )
}

function active(info, row) {
  if (!local(info, row) || !visible(row)) return false
  if (row.isArchived !== undefined && row.isArchived !== false) return false
  if (row.archivedAt != null || row.deletedAt != null || row.retiredAt != null) return false
  if (row.deleted || row.isDeleted || row.disabled || row.blocked) return false
  return row.enabled !== false && row.isActive !== false
}

function current(info, row, expected) {
  const { origin, ...fields } = row
  if (origin !== undefined && origin !== "codevisor" && origin !== "imported") return false
  if (expected === undefined && !timestamp(row.createdAt)) return false
  if (expected !== undefined && row.createdAt !== expected) return false
  return active(info, fields)
}

function localProject(info, project, owner, hosts) {
  const { isBot, ...fields } = project
  const home = project.id === owner.project
  if (isBot && !home && hosts.get(project.id)?.projectCreated !== project.createdAt) return false
  if (!current(info, fields, home ? owner.projectCreated : undefined)) return false
  if (project.locations === undefined) return true
  if (!Array.isArray(project.locations)) return false

  const locations = unique(project.locations, "serverId")
  const here = locations.find((location) => location.serverId === info.id)
  if (here?.projectId !== project.id || !active(info, here)) return false
  return here.createdAt === undefined || timestamp(here.createdAt)
}

function indexed(rows, accept) {
  const valid = unique(rows).filter(accept)
  return new Map(valid.map((row) => [row.id, row]))
}

function claims(rows, field) {
  const links = new Map()
  for (const row of rows) {
    if (!validId(row?.[field])) continue
    const key = row[field].toLowerCase()
    links.set(key, links.has(key) ? null : row)
  }
  return links
}

function localCheckouts(info, rows) {
  const paths = new Map()
  for (const row of rows) {
    if (row?.serverId !== info.id || row.retiredAt != null) continue
    paths.set(row.path, paths.has(row.path) ? null : row)
  }
  return indexed(rows, (row) => paths.get(row.path) === row && current(info, row))
}

function implicitHomes(info, navigation) {
  if (!navigation.workspaces.some((row) => row?.mainSessionId == null)) return new Map()
  const { workspaces } = projectNavigation(info, navigation)
  return new Map(workspaces.map((row) => [row.id, row.home?.id]))
}

function navigationIndex(info, navigation, owner, homes) {
  const hosts = new Map()
  for (const candidate of homes) {
    if (candidate?.id !== owner.id && localOwner(info, candidate))
      hosts.set(candidate.project, candidate)
  }
  const { projects, workspaces, panes = [], checkouts = [] } = navigation
  const chats = panes.filter((row) => row?.paneType === "chat" || row?.resourceKind === "session")
  return {
    info,
    owner,
    hosts,
    projects: indexed(projects, (row) => localProject(info, row, owner, hosts)),
    workspaces: indexed(workspaces, (row) =>
      current(info, row, row.id === owner.workspace ? owner.workspaceCreated : undefined)
    ),
    checkouts: localCheckouts(info, checkouts),
    homes: implicitHomes(info, navigation),
    panes: indexed(panes, (row) => current(info, row)),
    links: claims(chats, "resourceId"),
    mains: claims(workspaces, "mainSessionId")
  }
}

function validOwnership(session) {
  if (session.createdBy != null && !["agent", "user"].includes(session.createdBy)) return false
  if (session.origin != null && session.origin !== "codevisor") return false
  if (session.worktreeName != null && !stamp(session.worktreeName)) return false
  if (session.cwd != null && !validPath(session.cwd)) return false
  return [
    session.createdByAgentId,
    session.createdByAgentMachineId,
    session.forkedFromAgentId,
    session.forkedFromAgentMachineId
  ].every((value) => value == null || validId(value))
}

function verifiedChat(index, session) {
  const { info, owner } = index
  const root = session.id === owner.session
  if (session.serverId !== info.id || (!root && session.latestBotMessage != null)) return undefined
  if (session.isDetached != null && session.isDetached !== false) return undefined
  if (!validOwnership(session)) return undefined
  if (!current(info, session, root ? owner.sessionCreated : undefined)) return undefined
  const project = index.projects.get(session.projectId)
  if (!project) return undefined

  const host =
    project.isBot && project.id !== owner.project ? index.hosts.get(project.id) : undefined
  if (
    host &&
    (host.session === session.id ||
      host.workspace === session.workspaceId ||
      session.createdBy !== "agent")
  )
    return undefined

  const key = session.id.toLowerCase()
  const workspace = index.workspaces.get(session.workspaceId)
  const pane = index.links.get(key)
  if (!assigned(session, workspace, index.mains.get(key))) return undefined
  if (!consistentPane(session, pane, index.panes)) return undefined

  const id = pane?.checkoutId ?? session.checkoutId ?? workspace?.defaultCheckoutId
  const checkout = index.checkouts.get(id)
  if (id != null && !consistentCheckout(session, workspace, checkout)) return undefined
  const main = workspace?.mainSessionId ?? index.homes.get(session.workspaceId)
  return { session, project, workspace, checkout, main, host }
}

function assigned(session, workspace, main) {
  if (main !== undefined && (main !== workspace || main?.mainSessionId !== session.id)) return false
  if (session.workspaceId == null) return true
  return (
    workspace?.isArchived === false &&
    workspace.serverId === session.serverId &&
    workspace.projectId === session.projectId
  )
}

function consistentPane(session, pane, panes) {
  if (pane === undefined) return true
  return (
    pane != null &&
    panes.get(pane.id) === pane &&
    pane.providerId === "codevisor" &&
    pane.paneType === "chat" &&
    pane.resourceKind === "session" &&
    pane.resourceId === session.id &&
    (pane.resourceServerId == null || pane.resourceServerId === session.serverId) &&
    (pane.projectId === undefined || pane.projectId === session.projectId) &&
    pane.workspaceId != null &&
    pane.workspaceId === session.workspaceId
  )
}

function validPath(value) {
  return stamp(value) && posix.isAbsolute(value) && posix.normalize(value) === value
}

function consistentCheckout(session, workspace, checkout) {
  if (!checkout || !validPath(checkout.path)) return false
  if (checkout.serverId !== session.serverId || checkout.projectId !== session.projectId)
    return false
  if (session.checkoutId != null && session.checkoutId !== checkout.id) return false
  if (checkout.worktreeId != null && !validId(checkout.worktreeId)) return false
  if (checkout.worktreeName != null && !stamp(checkout.worktreeName)) return false
  if (
    session.worktreeName != null &&
    checkout.worktreeName != null &&
    session.worktreeName !== checkout.worktreeName
  )
    return false
  if (session.cwd != null && session.cwd !== checkout.path) return false
  if (workspace?.defaultCheckoutId !== checkout.id || workspace.rootDirectory == null) return true
  return workspace.rootDirectory === checkout.path
}

function reference(session) {
  if (validId(session.createdByAgentId) && session.createdByAgentMachineId != null) {
    return { id: session.createdByAgentId, machine: session.createdByAgentMachineId, kind: "agent" }
  }
  if (validId(session.forkedFromAgentId) && session.forkedFromAgentMachineId != null) {
    return {
      id: session.forkedFromAgentId,
      machine: session.forkedFromAgentMachineId,
      kind: "fork"
    }
  }
  return undefined
}

function childrenByParent(index, sessions) {
  const children = new Map()
  for (const session of sessions) {
    const link = reference(session)
    if (link?.machine !== index.info.id) continue
    const chat = verifiedChat(index, session)
    if (!chat) continue

    const key = link.id.toLowerCase()
    if (!children.has(key)) children.set(key, [])
    children.get(key).push({ ...chat, kind: link.kind })
  }
  return children
}

function descendants(home, children) {
  const result = new Map()
  const pending = [{ session: home.session, chain: Object.freeze([ownership(home)]) }]
  for (const parent of pending) {
    if (parent.chain.length >= 128) continue
    const id = parent.session.id
    for (const chat of children.get(id.toLowerCase()) ?? []) {
      const { session, project, kind } = chat
      const chain = Object.freeze([...parent.chain, ownership(chat)])
      const title = chatTitle(chat)
      const status = chatStatus(session, children.get(session.id.toLowerCase()))
      const row = { session, project, parent: id, kind, title, status, chain }
      result.set(session.id, row)
      pending.push(row)
    }
  }
  return result
}

function ownership({ session, project, workspace, checkout, host }) {
  return Object.freeze({
    id: session.id,
    ...(host && { host }),
    serverId: session.serverId,
    projectId: project.id,
    projectCreated: project.createdAt,
    createdAt: session.createdAt,
    createdBy: session.createdBy,
    createdByAgentId: session.createdByAgentId,
    createdByAgentMachineId: session.createdByAgentMachineId,
    forkedFromAgentId: session.forkedFromAgentId,
    forkedFromAgentMachineId: session.forkedFromAgentMachineId,
    workspaceId: session.workspaceId,
    workspaceCreated: workspace?.createdAt,
    checkoutId: session.checkoutId,
    checkout: checkout?.id,
    checkoutCreated: checkout?.createdAt,
    path: checkout?.path,
    worktreeId: checkout?.worktreeId,
    checkoutWorktreeName: checkout?.worktreeName,
    worktreeName: session.worktreeName,
    origin: session.origin,
    cwd: session.cwd
  })
}

function chatTitle({ session, workspace, main }) {
  const value = main === session.id ? workspace.name : session.title
  if (typeof value !== "string" || value.length > titleLimit || hasHiddenTag(value)) return "Chat"
  return botLabel(value) || "Chat"
}

function chatStatus(session, children) {
  if (session.pendingPlanApproval === true) return "approval"
  if (session.actionRequired === true) {
    const approval = ["approval", "planApproval"].includes(session.actionRequiredKind)
    return approval ? "approval" : "input"
  }
  if (session.sidebarState === "inProgress") return "working"
  if (children?.some(workingAgent)) return "waiting"
  if (session.lastTurnFailure === "error") return "failed"
  if (session.lastTurnFailure === "usageLimit") return "limited"
  return ""
}

function workingAgent(chat) {
  return chat.kind === "agent" && chat.session.sidebarState === "inProgress"
}
