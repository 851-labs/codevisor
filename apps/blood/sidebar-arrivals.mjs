import { chatMembership, directChat } from "./delivery-rules.mjs"
import { sidebarPacket } from "./project-packets.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { workspaceTabLimit } from "./workspaces.mjs"

export function completeListing(listing) {
  return (
    listing?.deleted === undefined &&
    ["projects", "workspaces", "panes", "sessions", "checkouts"].every((field) =>
      Array.isArray(listing?.[field])
    )
  )
}

function arrive(tab, row, context) {
  if (!tab || (tab.kind && tab.kind !== "chat")) return false
  const { fresh, observed, occupied, panes, listing } = context
  const owner = fresh.routes.get(tab.id)
  if (!owner || owner.workspaceId !== row.id || !observed.get(row.id)?.chats.has(tab.id))
    return false
  if (occupied.has(owner.id.toLowerCase()) || panes.has(owner.pane.toLowerCase())) return false
  const member = chatMembership(owner, listing)
  return (
    member &&
    directChat(owner, member.checkout, member.summary) &&
    member.summary.latestBotMessage == null
  )
}

function existing(old, current, row, sameChat) {
  return (
    old.key === current.key &&
    old.main &&
    old.main === current.main &&
    sameChat(old.chats.get(row.home.id), current.chats.get(row.home.id))
  )
}

export function planArrivals({
  listing,
  fresh,
  known,
  observed,
  sameChat,
  routes,
  reserved,
  listed,
  pending,
  groups
}) {
  const occupied = new Set([...routes.keys()].map((key) => key.toLowerCase()))
  const panes = new Set([...routes.values()].map((route) => route.pane?.toLowerCase()))
  const context = { fresh, observed, occupied, panes, listing }
  const session = pending?.session.toLowerCase()
  const claimed = new Set([...listed].map((id) => id.toLowerCase()))
  const workspaces = new Map(listing.workspaces.map((w) => [w?.id, w]))
  const additions = []
  const tabs = new Map()
  const order = groups
    ? groups.project(fresh.workspaces, listing).workspaces
    : groupedWorkspaces(fresh.workspaces)
  const before = new Map()
  let next
  for (const row of order.toReversed()) {
    if (listed.has(row.id)) next = row.id
    else if (next) before.set(row.id, next)
  }
  let deferred = false
  for (const row of order) {
    const id = row.id.toLowerCase()
    if (reserved.has(id) || !row.home || workspaces.get(row.id)?.mainSessionId !== row.home.id)
      continue
    const current = observed.get(row.id)
    if (!current?.main) continue
    if (pending?.workspace?.toLowerCase() === id || row.home.id.toLowerCase() === session) {
      deferred = true
      continue
    }
    const accepted = (tab) => {
      if (
        session &&
        (tab.id.toLowerCase() === session ||
          fresh.routes.get(tab.id)?.pane?.toLowerCase() === session)
      ) {
        deferred = true
        return false
      }
      return arrive(tab, row, context)
    }
    const old = known.get(row.id)
    if (old) {
      if (!existing(old, current, row, sameChat)) continue
      const incoming = row.tabs.filter(accepted)
      if (!incoming.length) continue
      const room = workspaceTabLimit - old.tabs.size
      if (room > 0) tabs.set(row.id, incoming.slice(0, room))
    } else {
      if (claimed.has(id) || listed.size + additions.length >= 128 || !accepted(row.home)) continue
      const entry = { ...row, tabs: row.tabs.filter(accepted) }
      if (before.has(row.id)) entry.insert_before = before.get(row.id)
      additions.push(entry)
    }
  }
  return { additions, tabs, deferred }
}

function size(value) {
  return Buffer.byteLength(JSON.stringify(value))
}

export function publishArrivals(reply, plan) {
  const { additions, tabs, projects } = plan
  let space = 990_000 - size(reply.sidebar)
  if (projects) {
    space -= size(sidebarPacket({ project_page: projects }))
    if (space < 0) throw new Error("Project list too large")
    reply.project_page = projects
  }
  let deferred = plan.deferred
  for (const [index, row] of additions.entries()) {
    const needed = size(row) + 256 + (row.tabs.length + 1) * 192
    if (needed > space) {
      additions.length = index
      deferred = true
      break
    }
    space -= needed
  }
  if (additions.length) reply.additions = additions
  for (const [id, added] of tabs) {
    const needed = size(added) + size(id) + 128 + added.length * 192
    if (needed > space) {
      tabs.delete(id)
      deferred = true
      continue
    }
    space -= needed
    let entry = reply.sidebar.find((row) => row.id === id)
    if (!entry) {
      entry = { id, tabs: [] }
      reply.sidebar.push(entry)
    }
    entry.added_tabs = added
  }
  plan.install()
  return deferred
}
