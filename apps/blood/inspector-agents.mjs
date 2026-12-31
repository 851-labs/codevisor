import { isDeepStrictEqual } from "node:util"

import { botLabel } from "./bot-roster.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { projectNavigation, unique, verifyTab as sameTab } from "./workspaces.mjs"

const childLimit = 64
const tableLimit = 16_384
const titleLimit = 4096

export async function agentRelations({ info, routes, get, verifyTab }, route) {
  const issued = routes.get(route)
  if (!localChat(info, issued, route)) throw unavailable()
  const expected = { ...issued }

  const listing = await get("navigation")
  if (routes.get(route) !== issued || !isDeepStrictEqual(issued, expected)) throw unavailable()
  return workspaceFamily({ info, routes, verifyTab }, route, listing)
}

export function workspaceFamily({ info, routes, verifyTab, decorate }, route, listing, verified) {
  if (!localChat(info, routes.get(route), route) || !snapshot(info, listing)) throw unavailable()
  const fresh = verified ?? projectNavigation(info, listing)
  const available = (id) => currentTab(verifyTab, routes.get(id), fresh.routes.get(id))
  if (!available(route)) throw unavailable()

  const chats = visibleChats(info, listing, routes, fresh.workspaces)
  const subject = chats.get(route.toLowerCase())
  if (!subject) throw unavailable()

  return relationRows(subject, parentLinks(chats), available, decorate)
}

export function workspaceLineage(route, listing) {
  const info = { id: route.serverId, machineId: listing?.machineId }
  if (!localChat(info, route, route.id) || !snapshot(info, listing)) return undefined
  const { routes, workspaces } = projectNavigation(info, listing)
  if (!currentTab(sameTab, route, routes.get(route.id))) return undefined
  const chats = visibleChats(info, listing, routes, workspaces)
  const links = parentLinks(chats)
  const chain = []
  let chat = chats.get(route.id.toLowerCase())
  while (chat && chain.length < childLimit) {
    const { session } = chat
    const tab = routes.get(session.id)
    chain.push({ session, tab })
    if (session.createdBy !== "agent") return tab ? chain.toReversed() : undefined
    const link = links.get(chat)
    if (link?.kind !== "agent" || link.parent.id !== session.createdByAgentId) return undefined
    chat = link.parent
  }
  return undefined
}

function unavailable() {
  return new Error("Chat no longer available")
}

function localChat(info, issued, route) {
  return (
    validId(info?.id) &&
    (info.kind === undefined ||
      info.kind === "local" ||
      (info.kind === "remote" && !!relayProfile(info))) &&
    (info.machineId === undefined || validId(info.machineId)) &&
    validId(route) &&
    issued?.id === route &&
    issued.serverId === info.id &&
    validId(issued.pane) &&
    issued.path === undefined
  )
}

function currentTab(verifyTab, issued, fresh) {
  if (!issued || !fresh) return false
  try {
    verifyTab(issued, fresh)
    verifyTab(fresh, issued)
    return true
  } catch {
    return false
  }
}

function snapshot(info, listing) {
  if (!visible(listing) || !local(info, listing)) return false
  if (listing.deleted !== undefined || listing.hasMore || listing.hasNewer) return false
  if (!Number.isSafeInteger(listing.eventCursor) || listing.eventCursor < 0) return false

  const { projects, workspaces, sessions, panes, checkouts = [] } = listing
  return [projects, workspaces, sessions, panes, checkouts].every(
    (rows) => Array.isArray(rows) && rows.length <= tableLimit
  )
}

function local(info, row) {
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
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

function active(info, row) {
  if (!local(info, row) || !timestamp(row.createdAt)) return false
  if (row.isArchived !== undefined && row.isArchived !== false) return false
  if (row.archivedAt != null || row.deletedAt != null || row.retiredAt != null) return false
  if (row.deleted || row.isDeleted || row.disabled || row.blocked) return false
  if (row.enabled === false || row.isActive === false || row.latestBotMessage != null) return false

  const { origin, ...fields } = row
  if (origin !== undefined && origin !== "codevisor" && origin !== "imported") return false
  return visible(fields)
}

function indexed(info, rows) {
  const current = unique(rows).filter((row) => active(info, row))
  return new Map(current.map((row) => [row.id, row]))
}

function localProject(info, project) {
  if (!active(info, project)) return false
  if (project.locations === undefined) return true
  if (!Array.isArray(project.locations)) return false

  const locations = unique(project.locations, "serverId")
  const here = locations.find((row) => row.serverId === info.id)
  return here?.projectId === project.id && active(info, here)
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

function navigationIndex(info, listing) {
  const projects = unique(listing.projects).filter((project) => localProject(info, project))
  const links = listing.panes.filter(
    (pane) => pane?.paneType === "chat" || pane?.resourceKind === "session"
  )
  return {
    projects: new Set(projects.map((project) => project.id)),
    workspaces: indexed(info, listing.workspaces),
    checkouts: indexed(info, listing.checkouts ?? []),
    panes: indexed(info, listing.panes),
    links: claims(links, "resourceId"),
    mains: claims(listing.workspaces, "mainSessionId")
  }
}

function visibleChats(info, listing, routes, workspaces) {
  const index = navigationIndex(info, listing)
  const homes = new Map(workspaces.map((row) => [row.id, row.home?.id]))
  const chats = new Map()
  for (const session of unique(listing.sessions)) {
    if (session.serverId !== info.id || !active(info, session)) continue
    if (!index.projects.has(session.projectId)) continue

    const key = session.id.toLowerCase()
    const workspace = index.workspaces.get(session.workspaceId)
    if (!sameSession(session, workspace, routes.get(session.id))) continue
    if (!assigned(session, workspace, index.mains.get(key))) continue
    const pane = index.links.get(key)
    if (!consistentPane(session, pane, index.panes)) continue
    if (!consistentCheckout(session, pane, workspace, index.checkouts)) continue

    const main = (workspace?.mainSessionId ?? homes.get(session.workspaceId)) === session.id
    chats.set(key, { id: session.id, session, name: main ? workspace.name : session.title })
  }
  return chats
}

function sameSession(session, workspace, issued) {
  if (!issued) return true
  return (
    issued.id === session.id &&
    issued.createdAt === session.createdAt &&
    issued.serverId === session.serverId &&
    issued.projectId === session.projectId &&
    issued.workspaceId === session.workspaceId &&
    issued.workspaceCreated === workspace?.createdAt
  )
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

function consistentCheckout(session, pane, workspace, checkouts) {
  const id = pane?.checkoutId ?? session.checkoutId ?? workspace?.defaultCheckoutId
  if (id == null) return true
  if (session.checkoutId != null && session.checkoutId !== id) return false

  const checkout = checkouts.get(id)
  if (typeof checkout?.path !== "string" || !checkout.path) return false
  if (checkout.serverId !== session.serverId || checkout.projectId !== session.projectId)
    return false
  if (session.cwd != null && session.cwd !== checkout.path) return false
  if (workspace?.defaultCheckoutId !== id || workspace.rootDirectory == null) return true
  return workspace.rootDirectory === checkout.path
}

function parentLinks(chats) {
  const links = new Map()
  for (const chat of chats.values()) {
    const { id, machine, kind } = reference(chat.session)
    if (!validId(id) || machine !== chat.session.serverId) continue
    const parent = chats.get(id.toLowerCase())
    if (parent && parent !== chat) links.set(chat, { parent, kind })
  }
  removeCycles(links)
  return links
}

function reference(session) {
  if (session.isDetached != null && session.isDetached !== false) return {}
  if (validId(session.createdByAgentId) && session.createdByAgentMachineId != null) {
    return {
      kind: "agent",
      id: session.createdByAgentId,
      machine: session.createdByAgentMachineId
    }
  }
  return {
    kind: "fork",
    id: session.forkedFromAgentId,
    machine: session.forkedFromAgentMachineId
  }
}

function removeCycles(links) {
  const seen = new Set()
  for (const start of links.keys()) {
    if (seen.has(start)) continue
    const path = new Set()
    let chat = start
    while (links.has(chat) && !seen.has(chat)) {
      seen.add(chat)
      path.add(chat)
      chat = links.get(chat).parent
    }
    while (path.delete(chat)) {
      const { parent } = links.get(chat)
      links.delete(chat)
      chat = parent
    }
  }
}

function relationRows(subject, links, available, decorate) {
  const busy = busyOwners(links)
  const row = (chat, kind) => ({
    id: chat.id,
    title: title(chat),
    kind,
    status: status(chat, busy),
    available: available(chat.id),
    ...decorate?.(chat, subject, links)
  })

  const children = childrenOf(subject, links).map((child) => row(child, links.get(child).kind))
  const link = links.get(subject)
  if (!link) return { children }
  return { parent: row(link.parent, link.kind), children }
}

function busyOwners(links) {
  const busy = new Set()
  for (const [child, { parent, kind }] of links) {
    if (kind === "agent" && child.session.sidebarState === "inProgress") busy.add(parent)
  }
  return busy
}

function childrenOf(subject, links) {
  const children = []
  for (const [child, link] of links) {
    if (link.parent === subject) children.push(child)
  }
  return children
    .toSorted((a, b) => Date.parse(a.session.createdAt) - Date.parse(b.session.createdAt))
    .slice(0, childLimit)
}

function title(chat) {
  const value = chat.name
  if (typeof value !== "string" || value.length > titleLimit || hasHiddenTag(value)) return "Chat"
  return botLabel(value) || "Chat"
}

function status(chat, busy) {
  const { session } = chat
  if (session.pendingPlanApproval === true) return "approval"
  if (session.actionRequired === true) {
    const approval = ["approval", "planApproval"].includes(session.actionRequiredKind)
    return approval ? "approval" : "input"
  }
  if (session.sidebarState === "inProgress") return "working"
  if (busy.has(chat)) return "waiting"
  if (session.lastTurnFailure === "error") return "failed"
  if (session.lastTurnFailure === "usageLimit") return "limited"
  return ""
}
