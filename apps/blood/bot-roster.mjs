import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { display, unique } from "./workspaces.mjs"

const rowLimit = 128

export function projectBots(info, navigation, bots, sections) {
  const listed = Array.isArray(bots) && bots.length > 0
  const available = listed && localMachine(info) && snapshot(navigation)
  if (!available) return { rows: [], routes: new Map() }

  const homes = indexHomes(navigation)
  const conversations = new Map()
  for (const bot of uniqueBots(bots)) {
    const entry = conversation(info, homes, bot)
    if (entry) conversations.set(bot.id, entry)
  }

  const visible = [...conversations.values()].toSorted(compare).slice(0, rowLimit)
  const rows = sidebarRows(visible, sections)
  const routes = new Map(rows.map(({ id }) => [id, conversations.get(id).route]))
  return { rows, routes }
}

export function verifyBot(expected, fresh) {
  const current = validRoute(expected) && isDeepStrictEqual(expected, fresh)
  if (!current) throw new Error("Bot conversation no longer available")
}

function localMachine(info) {
  return info?.kind === "local" && validId(info.id) && validId(info.machineId)
}

function snapshot(navigation) {
  return (
    Array.isArray(navigation?.projects) &&
    Array.isArray(navigation.workspaces) &&
    Array.isArray(navigation.sessions) &&
    (navigation.panes === undefined || Array.isArray(navigation.panes)) &&
    navigation.deleted === undefined
  )
}

function uniqueBots(bots) {
  const projects = new Set(unique(bots, "projectId"))
  const workspaces = new Set(unique(bots, "workspaceId"))
  const sessions = new Set(unique(bots, "sessionId"))
  const soleOwner = (bot) => projects.has(bot) && workspaces.has(bot) && sessions.has(bot)
  return unique(bots).filter(soleOwner)
}

function indexed(rows) {
  return new Map(unique(rows).map((row) => [row.id, row]))
}

function indexHomes({ projects, workspaces, sessions, panes = [] }) {
  const mains = new Set(unique(workspaces, "mainSessionId"))
  const homes = unique(workspaces).filter((workspace) => mains.has(workspace))
  return {
    projects: indexed(projects),
    workspaces: new Map(homes.map((workspace) => [workspace.id, workspace])),
    sessions: indexed(sessions),
    links: sessionLinks(panes)
  }
}

function sessionLinks(panes) {
  const links = new Map()
  const known = new Set(unique(panes))
  for (const pane of panes) {
    const chat = pane?.resourceKind === "session" || pane?.paneType === "chat"
    if (!chat) continue
    if (!validId(pane.resourceId)) continue

    const key = pane.resourceId.toLowerCase()
    const single = known.has(pane) && !links.has(key)
    links.set(key, single ? pane : null)
  }
  return links
}

function conversation(info, homes, bot) {
  if (bot.serverId !== info.id) return undefined
  if (typeof bot.isArchived !== "boolean") return undefined

  const name = botLabel(bot.name)
  if (!name) return undefined

  const project = homes.projects.get(bot.projectId)
  const workspace = homes.workspaces.get(bot.workspaceId)
  const session = homes.sessions.get(bot.sessionId)
  if (!botProject(project, info.id)) return undefined
  if (!botWorkspace(workspace, bot)) return undefined
  if (!homeSession(session, bot)) return undefined
  if (!consistentPane(homes.links, bot)) return undefined

  const route = botRoute(info, bot, project, workspace, session)
  if (!validRoute(route)) return undefined

  return {
    route,
    row: botRow(bot, name, session),
    position: positionForWorkspace(workspace),
    archiveTime: millis(bot.archivedAt) ?? millis(bot.createdAt) ?? 0
  }
}

function botRoute(info, bot, project, workspace, session) {
  return Object.freeze({
    id: bot.id,
    server: info.id,
    machine: info.machineId,
    project: project.id,
    workspace: workspace.id,
    session: session.id,
    botCreated: bot.createdAt,
    projectCreated: project.createdAt,
    workspaceCreated: workspace.createdAt,
    sessionCreated: session.createdAt,
    state: bot.isArchived ? "archived" : "active",
    archivedAt: bot.archivedAt ?? ""
  })
}

function botProject(project, server) {
  const home = project?.isBot === true && !project.isScratch
  if (!home) return false
  if (project.locations === undefined) return true
  if (!Array.isArray(project.locations)) return false
  const local = unique(project.locations, "serverId").find((place) => place.serverId === server)
  return local?.projectId === project.id
}

function botWorkspace(workspace, bot) {
  return (
    workspace?.serverId === bot.serverId &&
    workspace.projectId === bot.projectId &&
    workspace.mainSessionId === bot.sessionId &&
    workspace.isArchived === false &&
    workspace.archivedAt == null
  )
}

function homeSession(session, bot) {
  return (
    session?.serverId === bot.serverId &&
    session.projectId === bot.projectId &&
    session.workspaceId === bot.workspaceId &&
    (session.isArchived === undefined || session.isArchived === false) &&
    session.archivedAt == null
  )
}

function consistentPane(links, bot) {
  const pane = links.get(bot.sessionId.toLowerCase())
  if (pane === undefined) return true
  return (
    pane?.resourceId === bot.sessionId &&
    pane.workspaceId === bot.workspaceId &&
    pane.providerId === "codevisor" &&
    pane.paneType === "chat" &&
    pane.resourceKind === "session" &&
    (pane.resourceServerId == null || pane.resourceServerId === bot.serverId)
  )
}

function stamp(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function validRoute(route) {
  if (!route) return false
  const { id, server, machine, project, workspace, session, state, archivedAt } = route
  if (![id, server, machine, project, workspace, session].every(validId)) return false
  const created = [
    route.botCreated,
    route.projectCreated,
    route.workspaceCreated,
    route.sessionCreated
  ]
  if (!created.every(stamp)) return false
  if (state === "active") return archivedAt === ""
  return state === "archived" && (archivedAt === "" || stamp(archivedAt))
}

function botRow(bot, name, session) {
  const symbol = symbols.has(bot.symbolName) ? bot.symbolName : "sparkles"
  const row = { id: bot.id, name, symbol }
  const status = activity(session)
  const preview = messagePreview(session.latestBotMessage)
  const hasUnreadMessages = Number.isSafeInteger(session.unreadCount) && session.unreadCount > 0
  const unread = hasUnreadMessages || session.hasUnreadError === true

  if (validId(session.harnessId) && !bot.isArchived) row.harness = session.harnessId
  if (status) row.status = status
  if (preview) row.preview = preview
  if (unread) row.unread = true
  if (bot.isArchived) row.archived = true
  return row
}

function activity(session) {
  if (session.hasUnreadError === true) return "failed"
  const waiting = session.actionRequired === true || session.pendingPlanApproval === true
  if (waiting) return "waiting"
  if (session.sidebarState === "inProgress") return "working"
  return undefined
}

export function botLabel(value) {
  if (typeof value !== "string") return ""
  const text = value.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, " ").trim()
  const sensitive = privateMarkup.test(text) || absolutePath.test(text) || secret.test(text)
  if (sensitive) return ""
  return display(text.replace(identifier, "…"))
}

function messagePreview(message) {
  if (typeof message?.text !== "string") return undefined
  const previewOnly = Object.keys(message).every((key) => previewFields.has(key))
  if (!previewOnly) return undefined
  if (message.text.trim()) return botLabel(message.text)

  if (!Array.isArray(message.attachmentNames)) return undefined
  const name = botLabel(message.attachmentNames[0])
  const safeName = name !== "" && !/[\\/:]/.test(name)
  return safeName ? display("Attachment: " + name) : undefined
}

function sidebarRows(visible, sections) {
  const active = []
  const archived = []
  for (const { row } of visible) {
    if (!row.archived) active.push(row)
    else archived.push({ ...row, section: "archived" })
  }
  if (archived.length) archived[0].heading = "Archived"
  return [...activeRows(active, sections), ...archived]
}

function activeRows(active, sections) {
  if (sections?.namespace !== "bot-sections") return active
  const document = { namespace: "workspace-sections", entries: sections.entries }
  const named = groupedWorkspaces(active, document).filter((row) => row.section !== "list")
  for (const row of named) {
    if (row.heading) row.heading = botLabel(row.heading) || "Bots"
  }
  const members = new Set(named.map((row) => row.id))
  return [...active.filter((row) => !members.has(row.id)), ...named]
}

function compare(a, b) {
  if (a.row.archived !== b.row.archived) return a.row.archived ? 1 : -1
  const byArchiveTime = a.row.archived && a.archiveTime !== b.archiveTime
  if (byArchiveTime) return b.archiveTime - a.archiveTime
  if (a.position !== b.position) return a.position < b.position ? -1 : 1
  if (a.row.id === b.row.id) return 0
  return a.row.id < b.row.id ? -1 : 1
}

function millis(value) {
  if (typeof value !== "string") return undefined
  if (!zonedTime.test(value)) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

function positionForWorkspace({ sidebarPosition, createdAt, id }) {
  const placed = typeof sidebarPosition === "string" && positionPattern.test(sidebarPosition)
  if (placed) return sidebarPosition

  const epoch = Math.min(maxEpoch - 1, Math.max(0, millis(createdAt) ?? 0))
  const prefix = (maxEpoch - epoch).toString(16).padStart(12, "0")
  if (uuid.test(id)) return prefix + "8" + id.toLowerCase().replaceAll("-", "") + "8"
  return prefix + "9" + Buffer.from(id).toString("hex") + "8"
}

const maxEpoch = 0xffffffffffff
const previewFields = new Set(["text", "attachmentNames"])
const positionPattern = /^[0-9a-f]{12,1023}[1-9a-f]$/
const identifier = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi
const uuid = new RegExp("^" + identifier.source + "$", "i")
const privateMarkup = /<\/?codevisor-|\]\(|:\/\//i
const secret = /\bbearer\s+\S|(?:token|api[_-]?key|password)["']?\s*[:=]/i
const absolutePath = /(?:^|[\s("'\x60=:])(?:~?\/|[a-z]:\\)\S/i
const zonedTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i
const symbols = new Set([
  "sparkles",
  "brain",
  "wand.and.stars",
  "hammer",
  "wrench.and.screwdriver",
  "ant",
  "ladybug",
  "shield.lefthalf.filled",
  "magnifyingglass",
  "doc.text",
  "book",
  "paintbrush",
  "chart.line.uptrend.xyaxis",
  "bolt",
  "flame",
  "leaf",
  "paperplane",
  "bell",
  "star",
  "cpu"
])
