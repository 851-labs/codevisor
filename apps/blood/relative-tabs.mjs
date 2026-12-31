import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { workspaceFamily } from "./inspector-agents.mjs"
import { validId } from "./records.mjs"
import { samePane } from "./workspace-pane.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

const fields = [
  "id",
  "projectId",
  "workspaceId",
  "serverId",
  "createdAt",
  "checkoutId",
  "cwd",
  "createdByAgentId",
  "createdByAgentMachineId",
  "forkedFromAgentId",
  "forkedFromAgentMachineId",
  "agentSessionId",
  "harnessId",
  "harnessAccountId",
  "title"
]

export function requireRelative(test) {
  if (!test) throw new Error("Agent changed")
}

function plain(row) {
  return row && !row.isRunner && !row.isSandbox && !row.runnerId && !row.sandboxId && !row.isBot
}

function identity(session) {
  return Object.fromEntries(fields.map((key) => [key, session[key]]))
}

function hostId(chat, links) {
  let owner = chat
  while (owner && !owner.session.workspaceId) {
    const link = links.get(owner)
    if (!link || link.kind !== "agent") return undefined
    owner = link.parent
  }
  return owner?.session.workspaceId
}

function destination(chat, links, data) {
  const { fresh, routes, registry, listing } = data
  const session = chat.session
  if (routes.has(session.id)) return undefined
  const id = hostId(chat, links)
  if (!validId(id) || !registry.listed.has(id)) return undefined
  const current = registry.destinations.find((w) => w.id === id && !w.archived)
  const home = routes.get(current?.home?.id)
  if (!home?.checkout || !home.root || home.projectId !== session.projectId) return undefined
  if (!isDeepStrictEqual(home, fresh.routes.get(home.id))) return undefined
  if (current.tabs.length >= workspaceTabLimit || current.tabs.some((t) => t.id === session.id))
    return undefined
  const row = fresh.workspaces.find((w) => w.id === id)
  const host = listing.workspaces.find((w) => w.id === id)
  if (!plain(host) || host.mainSessionId !== home.id || row?.home?.id !== home.id) return undefined
  if (host.defaultCheckoutId !== home.checkout || host.rootDirectory !== home.root) return undefined
  if (session.checkoutId != null && session.checkoutId !== home.checkout) return undefined
  if (session.cwd != null && session.cwd !== home.root) return undefined
  const tab = row.tabs.find((t) => t.id === session.id)
  const known = fresh.routes.get(session.id)
  if (known) {
    if (
      !tab ||
      known.workspaceId !== id ||
      known.checkout !== home.checkout ||
      known.root !== home.root
    )
      return undefined
    return { home, known }
  }
  if (row.tabs.length >= workspaceTabLimit) return undefined
  if (listing.panes.some((p) => p?.resourceId?.toLowerCase() === session.id.toLowerCase()))
    return undefined
  return { home }
}

function registeredSide(session, { routes, registry, fresh, listing }) {
  if (!session.workspaceId || !registry.listed.has(session.workspaceId)) return undefined
  const entry = routes.get(session.id)
  if (!entry?.pane || !isDeepStrictEqual(entry, fresh.routes.get(session.id))) return undefined
  const host = listing.workspaces.find((w) => w.id === entry.workspaceId)
  if (
    !plain(host) ||
    !validId(host.mainSessionId) ||
    host.mainSessionId.toLowerCase() === session.id.toLowerCase()
  )
    return undefined
  const home = routes.get(host.mainSessionId)
  if (!home || home.workspaceId !== host.id || !isDeepStrictEqual(home, fresh.routes.get(home.id)))
    return undefined
  return {
    id: host.id,
    main: home.id,
    created: host.createdAt,
    pane: entry.pane,
    paneCreated: entry.paneCreated
  }
}

export function relativeTarget(chat, subject, links, data) {
  const { session } = chat
  const { listing } = data
  const project = listing.projects.find((row) => row.id === session.projectId)
  if (!plain(project) || !plain(session) || session.isDetached || !plain(subject.session))
    return undefined
  const side = registeredSide(session, data)
  const manage =
    data.manageAgents !== false &&
    (session.workspaceId == null || !!side) &&
    typeof session.title === "string"
  const tab = destination(chat, links, data)
  if (!manage && !tab) return undefined
  const target = identity(session)
  const source = identity(subject.session)
  return { source, target, project: project.id, created: project.createdAt, manage, side, tab }
}

export function resolveRelative(context, entry, listing, published) {
  const { routes, info, verifyTab } = context
  const { owner, auth, cursor } = entry
  requireRelative(owner === routes.get(owner.id) && listing.eventCursor >= cursor)
  const fresh = (context.project ?? projectNavigation)(info, listing)
  const id = auth.target.id
  let result
  const decorate = (chat, subject, links) => {
    if (chat.id !== id) return
    const found = relativeTarget(chat, subject, links, { ...context, listing, fresh })
    if (!found) return
    result = {
      listing,
      auth: found,
      session: chat.session,
      project: listing.projects.find((row) => row.id === chat.session.projectId),
      row: fresh.workspaces.find((w) => w.id === found.tab?.home.workspaceId)
    }
  }
  workspaceFamily({ info, routes, verifyTab, decorate }, owner.id, listing, fresh)
  requireRelative(result)
  if (!published) requireRelative(isDeepStrictEqual(auth, result.auth))
  else {
    const home = auth.tab.home
    const current = result.auth.tab?.known
    requireRelative(
      current && current.pane === published.id && current.paneCreated === published.createdAt
    )
    requireRelative(
      samePane(
        listing.panes.find((p) => p.id === published.id),
        home.workspaceId,
        published.pane
      )
    )
    const target = {
      ...auth.target,
      workspaceId: home.workspaceId,
      checkoutId: result.auth.target.checkoutId
    }
    requireRelative(
      isDeepStrictEqual(
        { ...auth, target, manage: false, tab: { home, known: current } },
        result.auth
      )
    )
  }
  return result
}

export async function openRelative(context, entry) {
  const { auth, owner } = entry
  const { routes, registry, inspector, get, write, sidebar } = context
  const { id } = auth.target
  const home = auth.tab.home
  const workspace = home.workspaceId
  const pending = auth.tab.known
  let found
  if (pending) found = resolveRelative(context, entry, await get("navigation"))
  else {
    const pane = {
      id: randomUUID(),
      providerId: "codevisor",
      paneType: "chat",
      title: "Chat",
      resourceKind: "session",
      resourceId: id
    }
    const path = "workspaces/" + workspace + "/panes/" + pane.id
    let cursor
    const receipt = await write(
      "PUT",
      path,
      pane,
      async () => {
        const listing = await get("navigation")
        resolveRelative(context, entry, listing)
        requireRelative(!listing.panes.some((p) => p.id?.toLowerCase() === pane.id))
        cursor = listing.eventCursor
      },
      "relative"
    )
    requireRelative(cursor !== undefined && samePane(receipt, workspace, pane))
    found = resolveRelative(context, { ...entry, cursor }, await get("navigation"), {
      ...receipt,
      pane
    })
  }
  requireRelative(routes.get(owner.id) === owner && !routes.has(id))
  const row = found.row
  const tab = row.tabs.find((item) => item.id === id)
  const route = found.auth.tab.known
  const combined = new Map(routes).set(id, route)
  inspector.register([{ id: workspace, tabs: [tab] }], combined, found.listing)
  requireRelative(tab.folder)
  routes.set(id, route)
  try {
    registry.addTabs(workspace, [tab], found.listing)
  } catch (error) {
    if (routes.get(id) === route) routes.delete(id)
    throw error
  }
  sidebar?.register(row, found.listing)
  return { ok: true, agent_id: id, agent_workspace: workspace, agent_tab: tab }
}
