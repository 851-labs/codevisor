import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { noticeSnapshot } from "./chat-notices.mjs"
import { chatMembership } from "./delivery-rules.mjs"
import { validId } from "./records.mjs"
import { ownedChat, projectNavigation, unique } from "./workspaces.mjs"

const route = "@attention"
const rejected = { route, ok: false }

function nonnegative(n) {
  return Number.isSafeInteger(n) && n >= 0
}

function status(session) {
  const {
    latestAttentionSequence: through,
    lastSeenAttentionSequence: seen,
    unreadCount: count,
    hasUnreadError: error
  } = session
  if (
    !nonnegative(through) ||
    !nonnegative(seen) ||
    seen > through ||
    !nonnegative(count) ||
    typeof error !== "boolean"
  )
    return undefined
  return { through, seen, count, error, unread: count > 0 || error || through > seen }
}

export function displayedSequence(owner, listing, page, reply) {
  const item = page.items.at(-1)
  const line = reply.lines.at(-1)
  if (!item || !line || line.position !== item.sequence || line.notice || line.streaming)
    return undefined
  const summary = unique(listing.sessions ?? []).find((row) => row.id === owner.id)
  if (!assignedTo(page.session, owner) || !assignedTo(summary, owner)) return undefined
  const state = noticeSnapshot(page.session)
  if (!state || state.through !== noticeSnapshot(summary)?.through) return undefined
  return state.through
}

function parse(raw) {
  if (typeof raw !== "string" || raw.length > 160 || !raw.startsWith(route + ":")) return undefined
  const value = JSON.parse(raw.slice(route.length + 1))
  if (!validId(value?.ticket) || !["read", "unread"].includes(value.action)) return undefined
  if (Object.keys(value).length !== 2 || raw !== route + ":" + JSON.stringify(value))
    return undefined
  return value
}

function indexed(rows) {
  return new Map(unique(rows ?? []).map((row) => [row.id, row]))
}

function assignedTo(session, owner) {
  return (
    session?.id === owner.id &&
    session.serverId === owner.serverId &&
    session.createdAt === owner.createdAt &&
    session.workspaceId === owner.workspaceId &&
    session.projectId === owner.projectId &&
    session.checkoutId === owner.checkout &&
    session.cwd === owner.root &&
    !session.isArchived &&
    !session.archivedAt &&
    !session.isBot
  )
}

function snapshot(listing, projected) {
  const projects = indexed(listing.projects)
  const workspaces = indexed(listing.workspaces)
  const panes = indexed(listing.panes)
  const sessions = indexed(listing.sessions)
  const checkouts = indexed(listing.checkouts)
  const mains = new Set(unique(listing.workspaces, "mainSessionId"))
  return (workspace, tab, home) => {
    const owner = projected.get(tab.id)
    if (!owner?.checkout || owner.workspaceId !== workspace || !owner.checkoutCreated)
      return undefined
    const row = workspaces.get(workspace)
    const project = projects.get(owner.projectId)
    const pane = panes.get(owner.pane)
    const session = sessions.get(owner.id)
    const checkout = checkouts.get(owner.checkout)
    if (
      !row ||
      row.archivedAt ||
      !project?.createdAt ||
      !pane?.createdAt ||
      !checkout ||
      !assignedTo(session, owner)
    )
      return undefined
    if (
      home &&
      (ownedChat(session) ||
        (row.mainSessionId != null && (row.mainSessionId !== owner.id || !mains.has(row))))
    )
      return undefined
    const source = JSON.stringify([
      home,
      row.mainSessionId,
      project.createdAt,
      pane.createdAt,
      checkout.worktreeId,
      checkout.worktreeName
    ])
    return { owner, source, state: status(session) }
  }
}

function confirmed(entry, session) {
  if (!assignedTo(session, entry.owner)) return false
  const next = status(session)
  const { through, seen, unread } = entry.state
  if (!next || next.through < through) return false
  if (!unread) return next.seen === seen && next.count > 0
  return next.seen >= through && (next.through > through || !next.unread)
}

export function validAttentionChange(method, path, body) {
  if (
    method !== "POST" ||
    !/^sessions\/[a-z0-9_-]{1,128}\/(read|unread)$/.test(path) ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    return false
  return path.endsWith("/unread")
    ? Object.keys(body).length === 0
    : Object.keys(body).length === 1 && nonnegative(body.throughSequence)
}

export function sidebarAttention({
  info,
  routes,
  verifyTab,
  get,
  post,
  update,
  refresh,
  focused,
  projectNavigation: navigation = projectNavigation
}) {
  const anchors = new WeakMap()
  const offers = new Map()
  let busy = false
  let through = 0

  function remove(workspace) {
    for (const [id, entry] of offers) if (entry.owner.workspaceId === workspace) offers.delete(id)
  }

  function collect(listing, rows, projected, owners, register, replace) {
    const at = listing.eventCursor
    if (!nonnegative(at) || at < through) return undefined
    const initial = new Map()
    const lookup = snapshot(listing, projected)
    const fresh = new Map()
    function offer(workspace, tab, home) {
      if (!tab || (tab.kind && tab.kind !== "chat")) return
      const candidate = lookup(workspace, tab, home)
      const owner = owners.get(tab.id)
      if (!candidate || !owner || busy) return
      try {
        verifyTab(owner, candidate.owner)
      } catch {
        return
      }
      if (register && !anchors.has(owner)) initial.set(owner, candidate.source)
      if (!candidate.state || (anchors.get(owner) ?? initial.get(owner)) !== candidate.source)
        return
      const previous = offers.get(owner.id)
      const same = previous?.owner === owner && isDeepStrictEqual(previous.state, candidate.state)
      const ticket = same ? previous.ticket : randomUUID()
      fresh.set(owner.id, { owner, source: candidate.source, state: candidate.state, home, ticket })
      tab.attention = { ticket, unread: candidate.state.unread }
      if (focused) tab.attention.sequence = candidate.state.through
    }
    for (const row of rows) {
      offer(row.id, row.home, true)
      for (const tab of row.tabs) offer(row.id, tab, false)
    }
    return () => {
      through = at
      for (const [owner, source] of initial) anchors.set(owner, source)
      if (replace === "all") offers.clear()
      if (replace === "rows") for (const row of rows) remove(row.id)
      for (const [id, entry] of fresh) offers.set(id, entry)
    }
  }

  function project(listing, rows, projected, register = false, append = false) {
    let replace = register ? "rows" : "all"
    if (append) replace = "none"
    collect(listing, rows, projected, routes, register, replace)?.()
  }

  function stage(listing, rows, projected, members) {
    if (busy) return undefined
    return collect(listing, rows, projected, members, true, "all")
  }

  async function change(raw) {
    if (busy) return rejected
    let request
    try {
      request = parse(raw)
    } catch {
      return rejected
    }
    if (!request) return rejected
    const entry = Array.from(offers.values()).find((item) => item.ticket === request.ticket)
    if (!entry || request.action !== (entry.state.unread ? "read" : "unread")) return rejected
    const { owner } = entry
    offers.delete(owner.id)
    busy = true
    refresh()
    try {
      function verify(listing) {
        if (
          !nonnegative(listing.eventCursor) ||
          listing.eventCursor < through ||
          routes.get(owner.id) !== owner
        )
          return false
        const fresh = navigation(info, listing)
        const row = fresh.workspaces.find((w) => w.id === owner.workspaceId)
        const tab = entry.home ? row?.home : row?.tabs.find((t) => t.id === owner.id)
        if (tab?.id !== owner.id || !chatMembership(owner, listing)) return false
        const current = snapshot(listing, fresh.routes)(owner.workspaceId, tab, entry.home)
        if (
          !current ||
          current.source !== entry.source ||
          !isDeepStrictEqual(current.state, entry.state)
        )
          return false
        verifyTab(owner, current.owner)
        through = listing.eventCursor
        return true
      }
      const body = entry.state.unread ? { throughSequence: entry.state.through } : {}
      const path = "sessions/" + encodeURIComponent(owner.id) + "/" + request.action
      if (!update && !verify(await get("navigation"))) return rejected
      let result
      if (update) result = await update(path, body, verify)
      else result = await post(path, body)
      if (routes.get(owner.id) !== owner || !confirmed(entry, result)) return rejected
      return { route, ok: true, key: entry.ticket }
    } catch {
      return rejected
    } finally {
      busy = false
      refresh()
    }
  }
  return { change, project, stage, remove }
}
