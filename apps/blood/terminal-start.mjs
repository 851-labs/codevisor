import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { localPaneSource as localSource, samePane } from "./workspace-pane.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

function startable(workspaces, navigation, routes) {
  const eligible = new Map()
  for (const workspace of workspaces) {
    const home = routes.get(workspace.home?.id)
    const source = localSource(home, navigation)
    if (
      !source ||
      workspace.archived ||
      workspace.id !== home.workspaceId ||
      workspace.tabs.length >= workspaceTabLimit
    )
      continue
    eligible.set(workspace.id, source)
    workspace.new_terminal = true
  }
  return eligible
}

export function terminalStart(
  { info, navigation, view, routes, project = projectNavigation },
  get,
  write,
  bind
) {
  const starts = startable(view.workspaces, navigation, routes)
  let offer
  let busy = false

  async function inspect(workspace, floor, saved = false) {
    const original = starts.get(workspace)
    requireCurrent(original)
    const listing = await get("navigation")
    requireCurrent(Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= floor)
    const fresh = project(info, listing)
    const current = fresh.workspaces.find((w) => w.id === workspace)
    requireCurrent(current && (saved || current.tabs.length < workspaceTabLimit))
    const home = fresh.routes.get(current.home?.id)
    requireCurrent(isDeepStrictEqual(localSource(home, listing), original))
    return { listing, checkout: checkoutIdentity(home.root, info), home, current, original }
  }

  async function plan(route, workspace) {
    offer = undefined
    const { listing, checkout, home, original } = await inspect(workspace, navigation.eventCursor)
    const ticket = randomUUID()
    offer = { ticket, workspace, checkout, original, cursor: listing.eventCursor }
    return { route, ok: true, ticket, name: home.root }
  }

  async function start(route, ticket) {
    requireCurrent(offer && offer.ticket === ticket)
    const { checkout, workspace, cursor, original } = offer
    offer = undefined
    requireCurrent(isDeepStrictEqual(original, starts.get(workspace)))
    const { listing, home } = await inspect(workspace, cursor)
    const pane = newPane(ticket, home)
    requireCurrent(
      !listing.panes.some(
        (row) =>
          row?.id?.toLowerCase() === ticket ||
          row?.resourceId?.toLowerCase() === pane.resourceId.toLowerCase()
      )
    )
    requireCurrent(isDeepStrictEqual(checkoutIdentity(home.root, info), checkout))
    const path = "workspaces/" + workspace + "/panes/" + ticket
    const saved = await write("PUT", path, pane)
    requireCurrent(samePane(saved, workspace, pane))
    const after = await inspect(workspace, listing.eventCursor, true)
    const row = after.listing.panes.find((item) => item?.id === ticket)
    requireCurrent(samePane(row, workspace, pane) && row.createdAt === saved.createdAt)
    requireCurrent(isDeepStrictEqual(after.checkout, checkout))
    const tab = after.current.tabs.find((item) => item.id === "terminal:" + ticket)
    requireCurrent(tab && tab.kind === "terminal")
    bind(after.listing, after.current, tab, pane.resourceId, checkout)
    const entry = { ...tab, terminal_access: true }
    try {
      await write("POST", "terminals", {
        sessionId: pane.resourceId,
        cwd: home.root,
        cols: 80,
        rows: 24
      })
    } catch {
      return { route, ok: true, entries: [entry], reason: "unconfirmed" }
    }
    return { route, ok: true, entries: [entry] }
  }

  async function handle(route) {
    const match = /^@terminal-(plan|create):([a-zA-Z0-9_-]{1,128})$/.exec(route)
    requireCurrent(match && !busy)
    busy = true
    try {
      if (match[1] === "plan") return await plan(route, match[2])
      return await start(route, match[2])
    } finally {
      busy = false
    }
  }

  handle.stage = (workspaces, listing, map, append) => {
    const next = startable(workspaces, listing, map)
    return () => {
      if (!append) starts.clear()
      for (const [id, source] of next) starts.set(id, source)
    }
  }
  return handle
}

function newPane(id, home) {
  return {
    id,
    providerId: "codevisor",
    paneType: "terminal",
    resourceKind: "terminal",
    resourceId: home.id.toUpperCase() + ":" + id.toUpperCase(),
    checkoutId: home.checkout,
    title: "Terminal"
  }
}

function requireCurrent(condition) {
  if (!condition) throw new Error("Cannot open a new terminal")
}
