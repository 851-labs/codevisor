import { lstatSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { projectDetails } from "./details.mjs"
import { validId } from "./records.mjs"
import { activeOwner, registeredMoves, under } from "./rename-panes.mjs"
import { workspaceFileOwner } from "./workspaces.mjs"

const tree = /^tree:\d{1,4}$/
const nodeLimit = 4096

export function trashEntries({ inspector, info, routes, get, verifyTab, recycle, offered }) {
  const tickets = new Set()
  const context = { inspector, info, routes, verifyTab }
  let busy = false

  function selection({ root, targets }) {
    const entries = []
    for (const { parent, key, id } of targets) {
      const listing = offered.get(parent)
      if (!listing || listing.root !== root || listing.key !== key) return undefined
      const child = listing.children.byId.get(id)
      if (!child || id === root || id === parent) return undefined
      entries.push({ parent, listing, child, id })
    }
    return entries
  }

  function snapshot(entries, navigation) {
    return entries.map(({ parent, listing, child, id }) => {
      if (offered.get(parent) !== listing || !current(context, listing)) changed()
      const owner = ownership(context, listing, child.path, navigation)
      if (!matchesDocument(listing, child, id, owner.panes)) changed()
      return owner
    })
  }

  function invalidate(entries) {
    for (const { parent, listing } of entries) {
      if (offered.get(parent) === listing) offered.delete(parent)
    }
    const folders = entries.filter(({ child }) => child.folder)
    if (!folders.length) return
    for (const [id, listing] of offered) {
      if (folders.some(({ child }) => under(listing.path, child.path))) offered.delete(id)
    }
  }

  async function dispatch(entries, ticket) {
    const failure = (status) => ({ ok: false, ticket, status, removed: [] })
    let before
    try {
      before = snapshot(entries, await get("navigation"))
      if (!entries.every(({ child }) => child.current())) return failure("changed")
    } catch {
      return failure("changed")
    }

    try {
      if ((await recycle(entries.map(nativeItem))) !== true) return failure("unconfirmed")
      const after = snapshot(entries, await get("navigation"))
      if (!isDeepStrictEqual(before, after)) return failure("unconfirmed")
      const removed = removedDocuments(context, entries, after)
      if (!entries.every(disappeared)) return failure("unconfirmed")
      return { ok: true, ticket, status: "trashed", removed }
    } catch {
      return failure("unconfirmed")
    }
  }

  async function trash(input) {
    let ticket = 0
    const blocked = () => ({ ok: false, ticket, status: "blocked", removed: [] })
    try {
      ticket = readTicket(input)
      if (!ticket || tickets.has(ticket) || busy || typeof recycle !== "function") return blocked()
      const request = readRequest(input)
      if (!request || request.ticket !== ticket) return blocked()
      const entries = selection(request)
      if (!entries) return { ok: false, ticket, status: "changed", removed: [] }
      if (overlapping(entries)) return blocked()

      busy = true
      tickets.add(ticket)
      if (tickets.size > nodeLimit) tickets.delete(tickets.values().next().value)
      try {
        return await dispatch(entries, ticket)
      } finally {
        busy = false
        invalidate(entries)
      }
    } catch {
      return blocked()
    }
  }

  return trash
}

function current({ info, routes, verifyTab }, { source, current: matches }) {
  if (info.kind !== "local" || source.serverId !== info.id) return false
  const route = routes.get(source.id)
  verifyTab(source, route)
  verifyTab(route, source)
  return matches()
}

function matchesDocument(listing, child, id, panes) {
  if (child.folder) return true
  if (panes.some(({ tab }) => tab.path !== child.path)) return false
  if (!listing.tabs.has(id)) return panes.length === 0
  const pane = panes.find((item) => item.id === id)
  return isDeepStrictEqual(pane?.tab, listing.tabs.get(id))
}

function plain(value) {
  if (!value || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}

function readTicket(input) {
  if (!plain(input)) return 0
  const ticket = Object.getOwnPropertyDescriptor(input, "ticket")?.value
  if (!Number.isSafeInteger(ticket) || ticket <= 0) return 0
  return ticket
}

function fields(value, names) {
  if (!plain(value) || Reflect.ownKeys(value).length !== names.length) return undefined
  const result = {}
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name)
    if (!descriptor || !Object.hasOwn(descriptor, "value")) return undefined
    result[name] = descriptor.value
  }
  return result
}

function readRequest(input) {
  const request = fields(input, ["ticket", "root", "targets"])
  if (typeof request?.root !== "string" || !tree.test(request.root)) return undefined
  const rows = request.targets
  if (!Array.isArray(rows) || !rows.length || rows.length > 256) return undefined
  if (Reflect.ownKeys(rows).length !== rows.length + 1) return undefined

  const targets = []
  for (let index = 0; index < rows.length; index++) {
    const row = Object.getOwnPropertyDescriptor(rows, index)?.value
    const target = fields(row, ["parent", "key", "id"])
    if (!validTarget(target)) return undefined
    targets.push(target)
  }
  return { ...request, targets }
}

function validTarget(target) {
  if (typeof target?.parent !== "string" || !tree.test(target.parent)) return false
  if (typeof target.key !== "string" || typeof target.id !== "string") return false
  if (target.id.startsWith("file:")) return validId(target.id.slice(5))
  return /^(?:tree|preview):\d{1,4}$/.test(target.id)
}

function pathKey(path) {
  if (process.platform === "darwin") return path.normalize("NFC").toLowerCase()
  return path
}

function overlapping(entries) {
  const paths = entries.map(({ child }) => pathKey(child.path))
  return paths.some((path, index) => paths.some((other, i) => index !== i && under(path, other)))
}

function changed() {
  throw new Error("Selection changed")
}

function ownership(context, listing, path, navigation) {
  const { info, inspector, routes } = context
  const { source, root } = listing
  const { workspace, checkout } = workspaceFileOwner(context, navigation, source, path)
  const scope = inspector.owner(root, routes)
  if (!source.path) {
    scope.session = source.id
    scope.sessionCreated = source.createdAt
  }
  projectDetails(scope, navigation)

  const project = navigation.projects.find((row) => row.id === source.projectId)
  const pane = navigation.panes.find((row) => row.id === source.pane)
  const owners = [project, workspace, checkout, pane]
  if (!source.path) owners.push(navigation.sessions.find((row) => row.id === source.id))
  if (!owners.every((row) => activeOwner(row, source))) changed()
  if (nestedOwner(navigation, source, path)) changed()

  const panes = registeredMoves({ info, routes }, source, navigation, [path, path])
  if (!panes) changed()
  return {
    projectCreated: project.createdAt,
    worktreeId: checkout.worktreeId,
    worktreeName: checkout.worktreeName,
    defaultCheckout: workspace.defaultCheckoutId,
    directory: workspace.rootDirectory,
    paneCheckout: pane.checkoutId,
    resourceServer: pane.resourceServerId,
    panes
  }
}

function nestedOwner(navigation, source, path) {
  const base = pathKey(source.root)
  const target = pathKey(path)
  function claims(row, directory) {
    if (row.serverId !== source.serverId || typeof directory !== "string" || !isAbsolute(directory))
      return false
    const root = pathKey(resolve(directory))
    if (root === base || !under(root, base)) return false
    return under(root, target) || under(target, root)
  }
  return (
    navigation.checkouts.some((row) => row.retiredAt == null && claims(row, row.path)) ||
    navigation.workspaces.some((row) => row.isArchived !== true && claims(row, row.rootDirectory))
  )
}

function nativeItem({ child }) {
  const { path, folder, identity } = child
  const [dev, ino, birthtimeNs] = identity.map(String)
  return { path, dev, ino, birthtimeNs, folder }
}

function disappeared({ child }) {
  return lstatSync(child.path, { throwIfNoEntry: false }) === undefined
}

function removedDocuments({ inspector, routes }, entries, owners) {
  const removed = new Set()
  for (const { id, child } of entries) if (!child.folder) removed.add(id)
  for (const { panes } of owners) for (const { id } of panes) removed.add(id)
  if (entries.every(({ id }) => id.startsWith("preview:"))) return [...removed]

  const source = entries[0].listing.source
  for (let index = 0; index < nodeLimit; index++) {
    const id = "preview:" + index
    let node
    try {
      node = inspector.imageSource(id, routes)
    } catch {
      continue
    }
    if (!sameCheckout(node.source, source)) continue
    if (entries.some(({ child }) => affected(node.path, child))) removed.add(id)
  }
  return [...removed]
}

function affected(path, child) {
  if (child.folder) return under(path, child.path)
  return path === child.path
}

function sameCheckout(route, source) {
  return (
    route.serverId === source.serverId &&
    route.workspaceId === source.workspaceId &&
    route.workspaceCreated === source.workspaceCreated &&
    route.projectId === source.projectId &&
    route.checkout === source.checkout &&
    route.checkoutCreated === source.checkoutCreated &&
    route.root === source.root
  )
}
