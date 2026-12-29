import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { answerBodies } from "./answer-bodies.mjs"
import { archivedConversation, verifiedArchive } from "./conversation.mjs"
import { validId } from "./records.mjs"
import { display, unique, workspaceGit } from "./workspaces.mjs"

const workspaceLimit = 128
const tabLimit = 64
const timestampLimit = 64
const closedTitles = new Map([
  ["browser", "Browser"],
  ["file", "File"],
  ["markdown", "File"]
])
const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i

export function archiveViews(info, navigation) {
  const routes = new Map()
  if (!localMachine(info) || !snapshot(navigation)) return { workspaces: [], routes }

  const index = archiveIndex(info, navigation)
  const workspaces = unique(navigation.workspaces)
    .filter((workspace) => archivedWorkspace(index, workspace))
    .toSorted(newestFirst)
    .slice(0, workspaceLimit)
    .map((workspace) => workspaceView(index, workspace, routes))
  return { workspaces, routes }
}

export async function readArchive(expected, info, get) {
  if (!expected || !localMachine(info)) throw new Error("Invalid archive route")
  const navigation = await get("navigation")
  const current = archiveViews(info, navigation).routes.get(expected.id)
  if (!sameRoute(expected, current)) throw new Error("Archived tab no longer available")

  const route = current.id
  if (current.kind !== "chat") return { route, ok: true, lines: [] }

  const session = navigation.sessions.find((row) => row?.id === current.sessionId)
  const page = await get("sessions/" + current.sessionId)
  verifiedArchive(session, page)
  const bodies = await answerBodies(page, get, async () => {
    const latest = archiveViews(info, await get("navigation")).routes.get(route)
    if (!sameRoute(expected, latest)) throw new Error("Archived tab no longer available")
    const fresh = await get("sessions/" + current.sessionId)
    verifiedArchive(session, fresh)
    return fresh
  })
  return { route, ok: true, lines: archivedConversation(session, page, bodies) }
}

function localMachine(info) {
  return info?.kind === "local" && validId(info.id) && validId(info.machineId)
}

function snapshot(navigation) {
  return (
    Number.isSafeInteger(navigation?.eventCursor) &&
    navigation.eventCursor >= 0 &&
    navigation.deleted === undefined &&
    Array.isArray(navigation.projects) &&
    Array.isArray(navigation.workspaces) &&
    Array.isArray(navigation.panes) &&
    Array.isArray(navigation.sessions)
  )
}

function archiveIndex(info, navigation) {
  const { projects, workspaces, panes, sessions, eventCursor } = navigation
  const local = unique(projects).filter((project) => localProject(project, info.id))
  const links = panes.filter(
    (pane) => pane?.paneType === "chat" || pane?.resourceKind === "session"
  )
  const agents = sessions.filter((session) => session?.serverId === info.id)
  return {
    info,
    cursor: eventCursor,
    git: workspaceGit(info, navigation),
    projects: new Map(local.map((project) => [project.id, project])),
    panes: Map.groupBy(unique(panes), (pane) => pane.workspaceId),
    links: new Set(unique(links, "resourceId")),
    mains: claims(workspaces, "mainSessionId"),
    sessions: claims(sessions, "id"),
    agents: new Set(unique(agents, "agentSessionId"))
  }
}

function claims(rows, field) {
  const owners = new Map()
  for (const row of rows) {
    if (!validId(row?.[field])) continue
    const key = row[field].toLowerCase()
    owners.set(key, owners.has(key) ? null : row)
  }
  return owners
}

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const date = timestamp.exec(value)?.[1]
  if (!date || !Number.isFinite(Date.parse(value))) return false
  return new Date(date).toISOString().startsWith(date)
}

function localProject(project, server) {
  if (project.isBot !== undefined && project.isBot !== false) return false
  if (project.serverId !== undefined && project.serverId !== server) return false
  if (project.isArchived || project.archivedAt != null) return false
  if (!validTime(project.createdAt) || !display(project.name)) return false
  if (!Array.isArray(project.locations)) return false

  const local = unique(project.locations, "serverId").find((place) => place.serverId === server)
  return local?.projectId === project.id
}

function archivedWorkspace(index, workspace) {
  return (
    workspace.serverId === index.info.id &&
    index.projects.has(workspace.projectId) &&
    workspace.isArchived === true &&
    validTime(workspace.createdAt) &&
    validTime(workspace.archivedAt) &&
    Date.parse(workspace.createdAt) <= Date.parse(workspace.archivedAt) &&
    (workspace.mainSessionId == null || validId(workspace.mainSessionId))
  )
}

function newestFirst(a, b) {
  const difference = Date.parse(b.archivedAt) - Date.parse(a.archivedAt)
  return difference || byId(a, b)
}

function byId(a, b) {
  const left = a.id.toLowerCase()
  const right = b.id.toLowerCase()
  if (left === right) return 0
  return left < right ? -1 : 1
}

function paneOrder(a, b) {
  const left = typeof a.position === "string" ? a.position : "\uffff"
  const right = typeof b.position === "string" ? b.position : "\uffff"
  if (left === right) return byId(a, b)
  return left < right ? -1 : 1
}

function workspaceView(index, workspace, routes) {
  const project = index.projects.get(workspace.projectId)
  const entries = visibleTabs(index, workspace)
  for (const entry of entries) {
    const route = archiveRoute(index, workspace, project, entry)
    routes.set(route.id, route)
  }

  const [home = null, ...tabs] = entries.map((entry) => entry.tab)
  return {
    archived: true,
    section: "archived",
    heading: "Archived",
    id: workspace.id,
    name: display(workspace.name) || "Workspace",
    project: display(project.name),
    handle: display(workspace.handle),
    ...index.git.fields(workspace),
    home,
    tabs
  }
}

function visibleTabs(index, workspace) {
  const panes = index.panes.get(workspace.id) ?? []
  const visible = panes
    .toSorted(paneOrder)
    .map((pane) => paneView(index, workspace, pane))
    .filter(Boolean)
  const main = visible.find(
    (entry) => entry.session && entry.session.id === workspace.mainSessionId
  )
  if (!main) return visible.slice(0, tabLimit)
  return [main, ...visible.filter((entry) => entry !== main).slice(0, tabLimit - 1)]
}

function paneView(index, workspace, pane) {
  if (!validId(pane.paneType)) return undefined
  if (pane.resourceServerId != null && pane.resourceServerId !== workspace.serverId)
    return undefined
  if (pane.createdAt !== undefined && !validTime(pane.createdAt)) return undefined
  const id = "archive:" + pane.id
  if (pane.providerId === "codevisor" && pane.paneType === "chat")
    return chatView(index, workspace, pane, id)
  if (pane.resourceKind === "session") return undefined

  const tab = placeholder(pane, id)
  if (!tab) return undefined
  return { pane, tab }
}

function placeholder(pane, id) {
  if (pane.providerId !== "codevisor") {
    if (pane.providerId !== "plugin-app" && !/^plugin:\S+$/.test(pane.providerId)) return undefined
    return { id, kind: "closed", title: display(pane.title) || "Plugin" }
  }
  if (pane.paneType === "terminal") {
    if (!visibleTerminal(pane)) return undefined
    return { id, kind: "terminal", title: "Terminal Ended" }
  }
  if (pane.paneType === "new-tab" || pane.paneType === "newTab")
    return { id, kind: "empty-tab", title: "Empty Tab" }
  const title = display(pane.title) || closedTitles.get(pane.paneType) || "Tab"
  return { id, kind: "closed", title }
}

function visibleTerminal(pane) {
  if (pane.resourceKind != null && pane.resourceKind !== "terminal") return false
  try {
    return !JSON.parse(pane.metadata ?? "{}")?.attachOnly
  } catch {
    return false
  }
}

function chatView(index, workspace, pane, id) {
  const empty = { id, kind: "empty-chat", title: "No Chat History" }
  if (pane.resourceKind == null && pane.resourceId == null) return { pane, tab: empty }
  if (pane.resourceKind !== "session" || !index.links.has(pane)) return undefined

  const key = pane.resourceId.toLowerCase()
  const main = index.mains.get(key)
  if (main !== undefined && (main !== workspace || main.mainSessionId !== pane.resourceId))
    return undefined

  const session = index.sessions.get(key)
  if (session === undefined) return { pane, tab: empty }
  if (!assigned(session, workspace, pane)) return undefined
  if (!readableChat(index, workspace, session)) return { pane, session, tab: empty }

  const tab = { id, kind: "chat", title: display(session.title) || display(pane.title) || "Chat" }
  if (validId(session.harnessId)) tab.harness = session.harnessId
  return { pane, session, tab }
}

function assigned(session, workspace, pane) {
  return (
    session?.id === pane.resourceId &&
    session.serverId === workspace.serverId &&
    session.projectId === workspace.projectId &&
    session.workspaceId === workspace.id &&
    (pane.checkoutId == null ||
      session.checkoutId == null ||
      pane.checkoutId === session.checkoutId)
  )
}

function readableChat(index, workspace, session) {
  return (
    index.agents.has(session) &&
    session.isArchived === true &&
    session.archivedAt === workspace.archivedAt &&
    validTime(session.createdAt) &&
    Date.parse(session.createdAt) <= Date.parse(workspace.archivedAt)
  )
}

function archiveRoute(index, workspace, project, { pane, tab, session }) {
  const identity = [
    index.info.id,
    index.info.machineId,
    project.id,
    project.createdAt,
    workspace.id,
    workspace.createdAt,
    workspace.archivedAt,
    pane.id,
    pane.createdAt,
    pane.providerId,
    pane.paneType,
    pane.resourceKind,
    pane.resourceId,
    pane.resourceServerId,
    pane.checkoutId,
    session?.id,
    session?.createdAt,
    session?.isArchived,
    session?.archivedAt,
    session?.agentSessionId,
    session?.harnessId,
    session?.harnessAccountId,
    session?.origin,
    session?.checkoutId
  ]
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex")
  const route = { id: tab.id, kind: tab.kind, workspaceId: workspace.id, cursor: index.cursor, key }
  if (tab.kind === "chat") route.sessionId = session.id
  return Object.freeze(route)
}

function sameRoute(expected, current) {
  if (!current || !(current.cursor >= expected.cursor)) return false
  return isDeepStrictEqual(current, { ...expected, cursor: current.cursor })
}
