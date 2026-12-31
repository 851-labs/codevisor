import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { agentRoute, requireAgent } from "./bot-agent-scope.mjs"
import { botDescendants } from "./bot-descendants.mjs"
import { readChatPage } from "./chat-page.mjs"
import { projectLabel } from "./details.mjs"
import { galleryPage } from "./gallery.mjs"
import { validId } from "./records.mjs"

function changed() {
  throw new Error("Agent no longer available")
}

function card({ session, title, status, kind }) {
  const badge = validId(session.harnessId) ? { harness: session.harnessId } : {}
  return { id: session.id, title, status, kind, available: true, ...badge }
}

export function botAgentPages(info, get, routes) {
  const scopes = new Map()
  const previous = new Map()
  function roomKey(route) {
    let found = scopes.get(route.id)
    if (!isDeepStrictEqual(found?.route, route)) {
      found = { route, token: randomUUID() }
      scopes.delete(route.id)
      scopes.set(route.id, found)
      if (scopes.size > 512) scopes.delete(scopes.keys().next().value)
    }
    return found.token
  }
  let current
  let choices = new Map()
  let revision = 0
  const sessions = { get: (id) => routes.get(id) ?? selected(id) }

  function selected(id) {
    if (current && id === current.id && !routes.has(id)) return current
    return undefined
  }

  function leave() {
    current = undefined
    choices = new Map()
    revision++
  }

  function list(owner, descendants, listing, source) {
    const rows = []
    const offered = new Map()
    const parent = source && descendants.get(source.parent)
    function offer(row) {
      const route = agentRoute(owner, row, listing)
      if (routes.has(route.id)) return false
      const previousRoute = scopes.get(route.id)?.route
      offered.set(route.id, isDeepStrictEqual(route, previousRoute) ? previousRoute : route)
      return true
    }
    if (source && parent && !offer(parent)) changed()
    for (const row of descendants.values()) {
      if (row.parent !== (source?.session.id ?? owner.session)) continue
      if (!routes.has(row.session.id)) rows.push(row)
    }
    rows.sort((a, b) => Date.parse(a.session.createdAt) - Date.parse(b.session.createdAt))
    const children = rows.slice(0, 64).filter(offer).map(card)
    let resume
    if (source) previous.set(owner.id, current)
    else {
      const remembered = previous.get(owner.id)
      const row = descendants.get(remembered?.id)
      if (row && isDeepStrictEqual(remembered, agentRoute(owner, row, listing)) && offer(row))
        resume = card(row)
      else previous.delete(owner.id)
    }
    choices = offered
    if (!source && !children.length && !resume) return {}
    return {
      bot_agents: {
        owner: owner.id,
        ...(source && { active: card(source), scope: roomKey(current) }),
        ...(resume && { resume }),
        ...(parent && { parent: card(parent) }),
        children
      }
    }
  }

  function home(owner, listing, homes) {
    leave()
    if (owner.state !== "active") return {}
    return list(owner, botDescendants(info, listing, owner, homes), listing)
  }

  function assertCurrent(route) {
    if (route !== selected(route.id)) changed()
  }

  async function snapshot(route) {
    assertCurrent(route)
    const started = revision
    const [navigation, bots, page] = await Promise.all([
      get("navigation"),
      get("bots"),
      get("sessions/" + route.id)
    ])
    assertCurrent(route)
    if (started !== revision) changed()
    const target = requireAgent(route, navigation, page, bots)
    return { navigation, bots, page, ...target }
  }

  async function open(id, options) {
    const requested = selected(id) ?? choices.get(id)
    if (!requested || routes.has(id)) changed()
    const { detail, earlier } = options
    if (current !== requested && (earlier || detail)) changed()
    current = requested
    const token = ++revision
    const { navigation, page } = await snapshot(current)
    const result = await readChatPage(requested, navigation, page, {
      ...options,
      focused: false,
      agents: undefined,
      actions: options.actions && { ...options.actions, forks: undefined, retries: undefined },
      pictures: { offer() {} },
      inspector: { links: () => [] }
    })
    const fresh = await snapshot(requested)
    if (
      token !== revision ||
      fresh.navigation.eventCursor < navigation.eventCursor ||
      fresh.page.eventCursor < page.eventCursor
    )
      changed()
    if (detail || earlier || !result.ok) return result
    return {
      ...result,
      ...list(requested.botAgent.owner, fresh.descendants, fresh.navigation, fresh.row)
    }
  }

  async function panel(route) {
    const [kind, , bot, session] = route.split(":")
    const agent = selected(session)
    if (!agent || agent.botAgent.owner.id !== bot) changed()
    const before = revision
    const { row, navigation } = await snapshot(agent)
    if (revision !== before) changed()
    if (kind === "info") {
      const project = projectLabel(row.project.name)
      const worktree = projectLabel(row.session.worktreeName)
      return { ok: true, route, details: { project: project || "Agent", worktree } }
    }
    if (!agent.workspaceId) return galleryPage(route, { media: [], links: [] })
    const data = await get(
      "workspaces/" + encodeURIComponent(agent.workspaceId) + "/" + kind + "?limit=60"
    )
    const fresh = await snapshot(agent)
    if (revision !== before || fresh.navigation.eventCursor < navigation.eventCursor) changed()
    return galleryPage(route, data)
  }

  function verify(route, navigation, page, bots) {
    assertCurrent(route)
    requireAgent(route, navigation, page, bots)
  }

  function writer(write) {
    return (method, path, body, validate, scope) => {
      const id = /^sessions\/([^/]+)\//.exec(path)?.[1]
      const room = selected(id)
      if (!room) return write(method, path, body, validate, scope)
      if (typeof validate !== "function" || scope === "bot") changed()
      const started = revision
      const check = (page, listing) => {
        if (revision !== started) changed()
        verify(room, listing.navigation, page, listing.bots)
        if (!isDeepStrictEqual(page.promptQueue, listing.queue)) changed()
        return validate(page, listing)
      }
      return write(method, path, body, check, "agent")
    }
  }

  return {
    home,
    leave,
    sessions,
    verify,
    writer,
    snapshot,
    panel,
    open,
    offered: (id) =>
      validId(id) && !routes.has(id) && (selected(id) !== undefined || choices.has(id))
  }
}
