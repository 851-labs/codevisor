import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { chatMembership, checkoutIdentity, directChat } from "./delivery-rules.mjs"
import { safeProjectPath } from "./settings-projects.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function terminalStart({ info, navigation, view, routes }, get, write, bind) {
  const starts = new Map()
  for (const workspace of view.workspaces) {
    const home = routes.get(workspace.home?.id)
    const source = localSource(home, navigation)
    if (
      !source ||
      workspace.archived ||
      workspace.id !== home.workspaceId ||
      workspace.tabs.length >= workspaceTabLimit
    )
      continue
    starts.set(workspace.id, source)
    workspace.new_terminal = true
  }
  let offer
  let busy = false

  async function inspect(workspace, floor, saved = false) {
    const original = starts.get(workspace)
    requireCurrent(original)
    const listing = await get("navigation")
    requireCurrent(Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= floor)
    const fresh = projectNavigation(info, listing)
    const current = fresh.workspaces.find((w) => w.id === workspace)
    requireCurrent(current && (saved || current.tabs.length < workspaceTabLimit))
    const home = fresh.routes.get(current.home?.id)
    requireCurrent(isDeepStrictEqual(localSource(home, listing), original))
    return { listing, checkout: checkoutIdentity(home.root), home, current }
  }

  async function plan(route, workspace) {
    offer = undefined
    const { listing, checkout, home } = await inspect(workspace, navigation.eventCursor)
    const ticket = randomUUID()
    offer = { ticket, workspace, checkout, cursor: listing.eventCursor }
    return { route, ok: true, ticket, name: home.root }
  }

  async function start(route, ticket) {
    requireCurrent(offer && offer.ticket === ticket)
    const { checkout, workspace, cursor } = offer
    offer = undefined
    const { listing, home } = await inspect(workspace, cursor)
    const pane = newPane(ticket, home)
    requireCurrent(
      !listing.panes.some(
        (row) =>
          row?.id?.toLowerCase() === ticket ||
          row?.resourceId?.toLowerCase() === pane.resourceId.toLowerCase()
      )
    )
    requireCurrent(isDeepStrictEqual(checkoutIdentity(home.root), checkout))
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

  return async function handle(route) {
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
}

function localSource(home, navigation) {
  if (!home || !uuid.test(home.id) || !safeProjectPath(home.root)) return undefined
  const membership = chatMembership(home, navigation)
  if (!membership) return undefined
  const { summary, project, checkout, pane } = membership
  const owner = navigation.workspaces.find((row) => row.id === home.workspaceId)
  if (
    owner.mainSessionId !== home.id ||
    owner.defaultCheckoutId !== checkout.id ||
    owner.rootDirectory !== home.root ||
    !directChat(home, checkout, summary)
  )
    return undefined
  return { ...home, projectCreated: project.createdAt, paneCreated: pane.createdAt }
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

function samePane(row, workspace, expected) {
  return (
    row?.workspaceId === workspace &&
    row.createdAt &&
    Object.entries(expected).every(([key, value]) => row[key] === value)
  )
}

function requireCurrent(condition) {
  if (!condition) throw new Error("Cannot open a new terminal")
}
