import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { launchUrl, pluginPath, pluginRoute } from "./plugin-launch.mjs"
import { pluginIdentity, pluginOffers, pluginOpening } from "./plugin-offers.mjs"
import { disabledNames } from "./plugin-overlays.mjs"
import { validId } from "./records.mjs"
import { localPaneSource, samePane } from "./workspace-pane.mjs"
import { projectNavigation, unique, workspaceTabLimit } from "./workspaces.mjs"

function requireCurrent(ok) {
  if (!ok) throw new Error("The workspace or plugin changed")
}

function locate(listing, workspace, pane, server, checkout) {
  const row = unique(listing.panes ?? []).find((item) => item.id === pane)
  if (
    !row ||
    row.workspaceId !== workspace ||
    !row.createdAt ||
    (row.checkoutId != null && row.checkoutId !== checkout)
  )
    return undefined
  const identity = pluginIdentity(row, server)
  if (!identity) return undefined
  const {
    createdAt,
    providerId,
    paneType,
    resourceKind,
    resourceId,
    resourceServerId,
    checkoutId,
    metadata,
    title
  } = row
  return {
    identity,
    createdAt,
    providerId,
    paneType,
    resourceKind,
    resourceId,
    resourceServerId,
    checkoutId,
    metadata,
    title
  }
}

function paneFields(snapshot) {
  const fields = {}
  for (const key of [
    "providerId",
    "paneType",
    "resourceKind",
    "resourceId",
    "resourceServerId",
    "checkoutId",
    "metadata",
    "title"
  ]) {
    const value = snapshot[key]
    if (value != null) fields[key] = value
  }
  return fields
}

function available(list, selection) {
  const key = pluginOpening(list, selection)
  requireCurrent(key)
  return key
}

export function pluginTabs({ info, navigation, view, routes }, get, write, port) {
  const workspaces = new Map()
  const panes = new Map()
  const offers = new Map()
  const closed = new Map()
  let busy = false
  let floor = navigation.eventCursor
  for (const workspace of view.workspaces) {
    const home = routes.get(workspace.home?.id)
    const source = localPaneSource(home, navigation)
    if (!source || workspace.archived || workspace.id !== source.workspaceId) continue
    const id = workspace.id
    workspaces.set(id, source)
    workspace.plugin_access = true
    for (const tab of workspace.tabs) {
      if (tab.kind !== "plugin") continue
      const pane = tab.id.slice("plugin:".length)
      const snapshot = locate(navigation, id, pane, info.id, home.checkout)
      if (!snapshot) continue
      panes.set(pane, { workspace: id, snapshot })
      tab.plugin_access = true
    }
  }

  async function inspect(workspace, expected) {
    const source = workspaces.get(workspace)
    requireCurrent(source)
    const listing = await get("navigation")
    requireCurrent(Number.isSafeInteger(listing.eventCursor) && listing.eventCursor >= floor)
    const fresh = projectNavigation(info, listing)
    const current = fresh.workspaces.find((row) => row.id === workspace)
    const home = fresh.routes.get(current?.home?.id)
    requireCurrent(current && isDeepStrictEqual(source, localPaneSource(home, listing)))
    const checkout = checkoutIdentity(home.root)
    if (expected) requireCurrent(isDeepStrictEqual(expected, checkout))
    floor = listing.eventCursor
    return { listing, current, home, checkout }
  }

  async function inventory() {
    const [list, state] = await Promise.all([get("mcps"), get("sync/mcp-overlays")])
    const disabled = disabledNames(state, info.id)
    requireCurrent(Array.isArray(list) && disabled)
    return list.map((server) =>
      disabled.has(server?.name) ? { ...server, enabled: false } : server
    )
  }

  async function discover(route, workspace) {
    offers.clear()
    const { checkout, current } = await inspect(workspace)
    requireCurrent(current.tabs.length < workspaceTabLimit)
    const list = await inventory()
    const entries = []
    const options = pluginOffers(list)
    for (const option of options.slice(0, 128)) {
      const ticket = randomUUID()
      const { plugin, paneType, title } = option
      const identity = { plugin, paneType, view: "" }
      const selection = available(list, identity)
      offers.set(ticket, {
        workspace,
        checkout,
        selection,
        identity,
        fields: { providerId: "plugin:" + plugin, paneType, title }
      })
      entries.push({ id: "plugin-offer:" + ticket, kind: "plugin-offer", title })
    }
    return { route, ok: true, entries, truncated: entries.length < options.length }
  }

  function find(pane, { listing, current, home }) {
    const snapshot = locate(listing, current.id, pane, info.id, home.checkout)
    const tab = current.tabs.find((item) => item.id === "plugin:" + pane)
    requireCurrent(snapshot && tab?.kind === "plugin")
    return { snapshot, tab }
  }

  async function create(route, id, offer) {
    const { workspace, selection, identity, checkout, fields } = offer
    const list = await inventory()
    const verified = available(list, identity)
    if (selection) requireCurrent(isDeepStrictEqual(verified, selection))
    const { listing, current } = await inspect(workspace, checkout)
    requireCurrent(current.tabs.length < workspaceTabLimit)
    requireCurrent(!listing.panes.some((pane) => pane?.id?.toLowerCase() === id))
    const body = { ...fields, id }
    const receipt = await write("PUT", "workspaces/" + workspace + "/panes/" + id, body)
    requireCurrent(samePane(receipt, workspace, body))
    const after = await inspect(workspace, checkout)
    const { snapshot, tab } = find(id, after)
    requireCurrent(
      snapshot.createdAt === receipt.createdAt &&
        isDeepStrictEqual(snapshot.identity, identity) &&
        Object.entries(fields).every(([key, value]) => snapshot[key] === value)
    )
    panes.set(id, { workspace, snapshot, checkout, selection: verified })
    return { route, ok: true, entries: [{ ...tab, plugin_access: true }] }
  }

  async function inspectPane(id, owner) {
    const fresh = await inspect(owner.workspace, owner.checkout)
    const { snapshot } = find(id, fresh)
    requireCurrent(isDeepStrictEqual(snapshot, owner.snapshot))
    owner.checkout ??= fresh.checkout
    return fresh.home
  }

  async function launch(route, id, owner, theme) {
    const { workspace, snapshot } = owner
    const { identity } = snapshot
    const verified = available(await inventory(), identity)
    if (owner.selection) requireCurrent(isDeepStrictEqual(owner.selection, verified))
    const home = await inspectPane(id, owner)
    if (!theme) return { route, ok: true }
    const reply = await write("POST", pluginPath(identity), {
      workspaceId: workspace,
      themeMode: theme
    })
    const { plugin, view: app } = identity
    const url = launchUrl(reply, port, app, theme)
    requireCurrent(url)
    requireCurrent(isDeepStrictEqual(available(await inventory(), identity), verified))
    await inspectPane(id, owner)
    owner.selection = verified
    const plugin_start = JSON.stringify({
      url,
      plugin,
      workspace,
      cwd: home.root,
      pane: id,
      view: app
    })
    return { route, ok: true, plugin_start }
  }

  async function close(route, id, owner) {
    await inspectPane(id, owner)
    const { workspace, checkout, snapshot, selection } = owner
    const path = "workspaces/" + workspace + "/panes/" + id + "/close"
    const receipt = await write("POST", path)
    requireCurrent(isDeepStrictEqual(receipt, {}))
    const { listing } = await inspect(workspace, checkout)
    requireCurrent(!listing.panes.some((item) => item?.id?.toLowerCase() === id.toLowerCase()))
    panes.delete(id)
    closed.set(id, {
      workspace,
      checkout,
      selection,
      identity: snapshot.identity,
      fields: paneFields(snapshot)
    })
    if (closed.size > 64) closed.delete(closed.keys().next().value)
    return { route, ok: true }
  }

  return async (route) => {
    const request = pluginRoute(route)
    requireCurrent(!busy && request && validId(request.id))
    const { action, id, theme } = request
    busy = true
    try {
      if (action === "list") return await discover(route, id)
      if (action === "create") {
        const offer = offers.get(id)
        requireCurrent(offer)
        offers.clear()
        return await create(route, id, offer)
      }
      if (action === "reopen") {
        const offer = closed.get(id)
        requireCurrent(offer)
        closed.delete(id)
        return await create(route, randomUUID(), offer)
      }
      const owner = panes.get(id)
      requireCurrent(owner)
      if (action === "close") return await close(route, id, owner)
      return await launch(route, id, owner, theme)
    } finally {
      busy = false
    }
  }
}
