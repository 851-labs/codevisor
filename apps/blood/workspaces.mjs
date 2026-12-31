import { createHash } from "node:crypto"

import { containingCheckout, documentRoute, documentTab } from "./documents.mjs"
import { chatCheckout } from "./inspector.mjs"
import { pluginSummary } from "./plugin-offers.mjs"
import { validId } from "./records.mjs"
import { sidebarGit } from "./sidebar-git.mjs"

export function unique(rows, key = "id") {
  const byId = new Map()
  for (const row of rows) {
    const value = row?.[key]
    if (!validId(value)) continue
    const id = value.toLowerCase()
    byId.set(id, byId.has(id) ? undefined : row)
  }
  return [...byId.values()].filter(Boolean)
}

export function display(text) {
  if (typeof text !== "string") return ""
  return text
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 256)
    .toWellFormed()
}

export const workspaceTabLimit = 64

export function workspaceGit(info, navigation) {
  return sidebarGit(info, navigation, { unique, display })
}

export function workspaceFileOwner({ info, verifyTab: verify }, listing, source, path) {
  const fresh = projectNavigation(info, listing)
  verify(source, fresh.routes.get(source.id))
  const workspace = listing.workspaces.find((item) => item.id === source.workspaceId)
  const checkout = containingCheckout(path, workspace, listing.checkouts ?? [])
  if (
    !checkout ||
    checkout.id !== source.checkout ||
    checkout.path !== source.root ||
    checkout.createdAt !== source.checkoutCreated
  )
    throw new Error("The selected checkout changed.")
  return { workspace, checkout }
}

export function verifyTab(expected, fresh) {
  if (!fresh || Object.keys(expected).some((key) => fresh[key] !== expected[key]))
    throw new Error("Workspace tab no longer available")
}

export function projectNavigation(info, navigation) {
  const { sessions, busyOwners, mainChat } = workspaceSessions(navigation, info.id)
  const git = workspaceGit(info, navigation)
  const listedPanes = navigation.panes ?? []
  const sessionLinks = listedPanes.filter((pane) => pane?.resourceKind === "session")
  const sessionPanes = new Set(unique(sessionLinks, "resourceId"))
  const panes = unique(listedPanes).toSorted((a, b) => {
    if (a.position === b.position) return a.id.localeCompare(b.id)
    return (a.position ?? "\uffff") < (b.position ?? "\uffff") ? -1 : 1
  })
  const checkouts = navigation.checkouts ?? []
  const routes = new Map()
  const projects = new Map()
  for (const project of unique(navigation.projects)) {
    if (project.isBot || !display(project.name)) continue
    projects.set(project.id, {
      id: project.id,
      name: display(project.name),
      scratch: project.isScratch
    })
  }
  const workspaces = unique(navigation.workspaces)
    .filter((w) => w.serverId === info.id && w.isArchived === false && projects.has(w.projectId))
    .toSorted((a, b) => {
      const x = a.sidebarPosition ?? "\uffff"
      const y = b.sidebarPosition ?? "\uffff"
      if (x === y) return a.id.localeCompare(b.id)
      return x < y ? -1 : 1
    })
    .slice(0, 128)
    .map((w) => {
      const tabs = []
      let home = null
      for (const pane of panes) {
        if (pane.workspaceId !== w.id) continue
        if (
          tabs.length >= workspaceTabLimit &&
          (pane.paneType !== "chat" || pane.resourceId !== w.mainSessionId)
        )
          continue
        if (
          typeof pane.providerId === "string" &&
          (pane.providerId.startsWith("plugin:") || pane.providerId === "plugin-app")
        ) {
          const plugin = pluginSummary(pane, info.id)
          if (plugin) tabs.push(plugin)
          continue
        }
        if (pane.paneType === "browser" || pane.paneType === "terminal") {
          const tab = paneSummary(pane, info.id)
          if (tab) tabs.push(tab)
          continue
        }
        if (pane.paneType === "file") {
          const route = documentRoute(pane, w, checkouts)
          if (route) {
            tabs.push(documentTab(route))
            routes.set(route.id, route)
          }
          continue
        }
        if (
          pane.paneType !== "chat" ||
          pane.providerId !== "codevisor" ||
          !sessionPanes.has(pane) ||
          (pane.resourceServerId != null && pane.resourceServerId !== info.id)
        )
          continue
        const session = sessions.get(pane.resourceId)
        if (!assignedChat(session, w) || routes.has(session.id)) continue
        const { id, createdAt } = session
        routes.set(id, {
          id,
          createdAt,
          serverId: info.id,
          workspaceId: w.id,
          projectId: w.projectId,
          workspaceCreated: w.createdAt,
          pane: pane.id,
          paneCreated: pane.createdAt,
          ...chatCheckout(pane, session, w, checkouts)
        })
        const chat = {
          id,
          title: display(session.title) || "Chat",
          harness: validId(session.harnessId) ? session.harnessId : ""
        }
        const mark = chatMark(session)
        if (mark) chat.mark = mark
        if (id === w.mainSessionId) home = chat
        else {
          home ??= chat
          tabs.push(chat)
        }
      }
      const main = mainChat(w, home)
      return {
        name: display(w.name) || "Workspace",
        id: w.id,
        project: projects.get(w.projectId).name,
        handle: display(w.handle),
        tabs: tabs.filter((tab) => tab !== home),
        home,
        ...git.fields(w),
        ...workspaceIndicators(main, busyOwners, tabs)
      }
    })
  return {
    routes,
    machine: display(info.name),
    symbol:
      typeof info.icon === "string" && /^[a-z0-9.]{1,48}$/.test(info.icon)
        ? info.icon
        : "desktopcomputer",
    projects: [...projects.values()]
      .filter((p) => !p.scratch)
      .slice(0, 128)
      .map(({ id, name }) => ({ id, name })),
    workspaces
  }
}

function activeSession(session, serverId) {
  return session && session.serverId === serverId && !session.isArchived && !session.archivedAt
}

function assignedChat(session, workspace) {
  return (
    activeSession(session, workspace.serverId) &&
    session.projectId === workspace.projectId &&
    session.workspaceId === workspace.id &&
    Boolean(session.createdAt) &&
    Boolean(workspace.createdAt)
  )
}

export function workspaceSessions(navigation, serverId) {
  const sessions = new Map(
    unique(navigation.sessions ?? []).map((session) => [session.id, session])
  )
  const linked = linkedSessions(navigation.panes ?? [])
  const busyOwners = new Set()
  const closed = new Map()
  for (const session of sessions.values()) {
    if (!activeSession(session, serverId)) continue
    if (busyChild(session)) busyOwners.add(session.createdByAgentId.toLowerCase())

    if (!session.workspaceId || linked.has(session.id.toLowerCase())) continue
    if (!closed.has(session.workspaceId)) closed.set(session.workspaceId, [])
    closed.get(session.workspaceId).push(session)
  }
  function mainChat(workspace, home) {
    return sessions.get(home?.id) ?? closedChat(workspace, closed.get(workspace.id))
  }
  return { sessions, busyOwners, mainChat }
}

function linkedSessions(panes) {
  const linked = new Set()
  for (const pane of panes) {
    if (pane?.paneType !== "chat" && pane?.resourceKind !== "session") continue
    if (validId(pane.resourceId)) linked.add(pane.resourceId.toLowerCase())
  }
  return linked
}

function closedChat(workspace, candidates = []) {
  const assigned = candidates.filter((session) => assignedChat(session, workspace))
  if (assigned.length === 1) return assigned[0]
  return assigned.find((session) => session.id === workspace.mainSessionId)
}

function stamp(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128
}

export function workspaceKeys(info, navigation, rows) {
  const projects = new Map(unique(navigation.projects).map((p) => [p.id, p]))
  const workspaces = new Map(unique(navigation.workspaces).map((w) => [w.id, w]))
  const sessions = new Map(unique(navigation.sessions ?? []).map((s) => [s.id, s]))
  const result = new Map()
  for (const row of rows) {
    const w = workspaces.get(row.id)
    const p = projects.get(w?.projectId)
    if (
      !w ||
      w.serverId !== info.id ||
      w.isArchived !== false ||
      w.archivedAt ||
      !stamp(w.createdAt) ||
      !p ||
      p.isBot ||
      !stamp(p.createdAt)
    )
      continue
    const main = sessions.get(w.mainSessionId ?? row.home?.id)
    if (main && ownedChat(main)) continue
    const identity = [info.id, info.machineId, p.id, p.createdAt, w.id, w.createdAt]
    result.set(w.id, createHash("sha256").update(JSON.stringify(identity)).digest("hex"))
  }
  return result
}

export function ownedChat(session) {
  return (
    !session.isDetached &&
    validId(session.createdByAgentId) &&
    validId(session.createdByAgentMachineId) &&
    session.createdByAgentId.toLowerCase() !== session.id.toLowerCase() &&
    session.forkedFromAgentId == null &&
    session.forkedFromAgentMachineId == null
  )
}

function busyChild(session) {
  return (
    isWorking(session) && ownedChat(session) && session.createdByAgentMachineId === session.serverId
  )
}

function isWorking(session) {
  return session.sidebarState === "inProgress"
}

function hasUnread(session) {
  return Number.isSafeInteger(session.unreadCount) && session.unreadCount > 0
}

function chatMark(session, quiet = false) {
  if (!quiet) {
    if (session.hasUnreadError === true) return "error"
    if (session.actionRequired === true) return "actionRequired"
  }
  if (isWorking(session)) return "working"
  if (!quiet && hasUnread(session)) return "unread"
  return undefined
}

function workspaceIndicators(main, busyOwners, tabs) {
  if (!main) {
    const working = tabs.some((tab) => tab.kind === "terminal" && tab.detail === "working")
    return working ? { status: "working", mark: "working" } : {}
  }

  const status = workspaceStatus(main, busyOwners)
  const mark = workspaceMark(main, status)
  const indicators = {}
  if (status) indicators.status = status
  if (mark) indicators.mark = mark
  if (status === "working") {
    const since = workingSince(main.workingStartedAt)
    if (since) indicators.working_since_ms = since
  }
  return indicators
}

function workspaceStatus(session, busyOwners) {
  if (session.pendingPlanApproval === true) return "approval"
  if (session.actionRequired === true) {
    const approval = ["approval", "planApproval"].includes(session.actionRequiredKind)
    return approval ? "approval" : "input"
  }
  if (isWorking(session)) return "working"
  if (busyOwners.has(session.id.toLowerCase())) return "waiting"
  if (session.lastTurnFailure === "error") return "failed"
  if (session.lastTurnFailure === "usageLimit") return "limited"
  return undefined
}

function workspaceMark(session, status) {
  const quiet = ownedChat(session)
  const showsUnread = !quiet && hasUnread(session)
  if (replacesLeadingIcon(status, showsUnread)) return status
  return chatMark(session, quiet)
}

function replacesLeadingIcon(status, showsUnread) {
  if (status === "waiting") return !showsUnread
  return status !== undefined && status !== "working"
}

const timestamp =
  /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):\d\d)$/i

function workingSince(value) {
  if (typeof value !== "string") return undefined
  const date = timestamp.exec(value)?.[1]
  if (!date) return undefined

  const millis = Date.parse(value)
  if (!(millis > 0)) return undefined
  if (!new Date(date).toISOString().startsWith(date)) return undefined
  return millis
}

export function paneSummary(pane, server) {
  if (
    pane.providerId !== "codevisor" ||
    (pane.resourceServerId != null && pane.resourceServerId !== server)
  )
    return undefined
  const kind = pane.paneType
  const id = kind + ":" + pane.id
  let metadata
  try {
    metadata = JSON.parse(pane.metadata ?? "{}")
  } catch {
    if (kind === "terminal") return undefined
  }
  if (kind === "terminal") {
    if (metadata?.attachOnly || (pane.resourceKind != null && pane.resourceKind !== "terminal"))
      return undefined
    const title = display(pane.title) || display(pane.liveTitle) || "Terminal"
    const states = ["working", "done", "blocked", "error", "idle"]
    const detail = states.includes(pane.terminalActivity) ? pane.terminalActivity : ""
    return { id, kind, title, detail }
  }
  if (pane.resourceKind != null || pane.resourceId != null) return undefined
  const title = display(pane.title) || "Browser"
  const url = typeof metadata?.url === "string" ? URL.parse(metadata.url) : null
  const detail =
    url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.origin
      : ""
  const tab = { id, kind, title, detail }
  if (typeof metadata?.favicon === "string" && /^[0-9a-f]{64}$/.test(metadata.favicon))
    tab.favicon = metadata.favicon
  return tab
}
