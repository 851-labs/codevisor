import { randomBytes } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { dirname, join, sep } from "node:path"

import { documentReply, documentRequest, documentTab, localCheckout } from "./documents.mjs"
import { galleryPage } from "./gallery.mjs"
import { fileLinks } from "./links.mjs"
import { under } from "./rename-panes.mjs"

const nodeLimit = 4096
const maxNameBytes = 255

export function chatCheckout(pane, session, workspace, checkouts) {
  const id = pane.checkoutId ?? session.checkoutId ?? workspace.defaultCheckoutId
  if (session.checkoutId != null && id !== session.checkoutId) return undefined

  const candidate = localCheckout(workspace, checkouts, id)
  if (!candidate) return undefined
  if (session.cwd != null && session.cwd !== candidate.path) return undefined
  return { root: candidate.path, checkout: id, checkoutCreated: candidate.createdAt }
}

export function validEntryName(name) {
  if (typeof name !== "string" || !name || name.length > maxNameBytes) return false
  if (!name.isWellFormed() || Buffer.byteLength(name) > maxNameBytes) return false
  if (name !== name.trim() || /^\p{Default_Ignorable_Code_Point}/u.test(name)) return false
  if (/[\\/:\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name)) return false

  const component = name.replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "").trimEnd()
  return component !== "." && component !== ".." && component.toLowerCase() !== ".git"
}

function versionedText({ version, writable }) {
  return (
    typeof version === "string" && /^[a-f0-9]{64}$/.test(version) && typeof writable === "boolean"
  )
}

function scope(route) {
  const { root, serverId, projectId, checkout, checkoutCreated, workspaceId, workspaceCreated } =
    route
  return JSON.stringify([
    root,
    serverId,
    projectId,
    checkout,
    checkoutCreated,
    workspaceId,
    workspaceCreated
  ])
}

function visible(entry, parent) {
  return (
    validEntryName(entry?.name) &&
    entry.path === join(parent, entry.name) &&
    typeof entry.isDirectory === "boolean" &&
    !entry.isSymbolicLink
  )
}

function verifyFolder(path) {
  const folder = lstatSync(path, { bigint: true })
  if (!folder.isDirectory() || realpathSync.native(path) !== path)
    throw new Error("The folder moved")
  return [folder.dev, folder.ino, folder.birthtimeNs].join(":")
}

function folderIdentity(node) {
  const root = verifyFolder(node.root)
  if (node.path === node.root) return root
  return root + "/" + verifyFolder(node.path)
}

function listedIdentity(path, folder) {
  try {
    if (folder) return verifyFolder(path)
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!file?.isFile() || file.nlink !== 1n || realpathSync.native(path) !== path) return undefined
    return [file.dev, file.ino, file.birthtimeNs, file.size, file.mtimeNs, file.ctimeNs].join(":")
  } catch {
    return undefined
  }
}

function ambiguousNames(rows) {
  const names = new Map()
  const conflicts = new Set()
  for (const { name, path } of rows) {
    const key = name.normalize("NFC").toLowerCase()
    if (names.has(key)) {
      conflicts.add(names.get(key))
      conflicts.add(path)
    }
    names.set(key, path)
  }
  return conflicts
}

export function rootOwner(source) {
  return {
    server: source.serverId,
    workspace: source.workspaceId,
    project: source.projectId,
    workspaceCreated: source.workspaceCreated,
    checkout: source.checkout,
    checkoutCreated: source.checkoutCreated
  }
}

export class Inspector {
  #nodes = new Map()
  #sequence = 0
  #ids = new Map()
  #documents = new Map()
  #pending = new Map()
  #listings = new WeakMap()
  #listed = new Map()
  #fileTabs = new Map()

  #observe
  #forget

  constructor(workspaces, routes, observe, forget) {
    this.#observe = observe
    this.#forget = forget
    this.register(workspaces, routes)
  }

  register(workspaces, routes) {
    for (const workspace of workspaces) {
      for (const tab of [workspace.home, ...workspace.tabs]) {
        const route = routes.get(tab?.id)
        if (!route?.root) continue
        const directory = this.#node(route, route.root, true)
        if (!directory) continue
        tab.folder = directory
        if (route.path) {
          this.#ids.set(this.#key(route, route.path, false), tab.id)
          this.#fileTabs.set(tab.id, route)
        }
      }
    }
  }

  #key(route, path, folder) {
    return JSON.stringify([scope(route), path, folder])
  }

  #node(route, path, folder) {
    const key = this.#key(route, path, folder)
    const previous = this.#ids.get(key)
    if (previous) return previous
    if (this.#sequence >= nodeLimit) return undefined
    const id = (folder ? "tree:" : "preview:") + this.#sequence++
    this.#nodes.set(id, { id, path, folder, source: route, root: route.root })
    this.#ids.set(key, id)
    return id
  }

  siblingImage(route, name) {
    const path = join(dirname(route.path), name)
    const folder = this.#ids.get(this.#key(route, route.root, true))
    const id = this.#node(route, path, false)
    if (!folder || !id?.startsWith("preview:")) throw new Error("Choose an unopened image.")
    return { ...documentTab({ id, path }), folder, temporary: true }
  }

  imageSource(id, routes) {
    if (id.startsWith("file:")) {
      const route = routes.get(id)
      if (route?.path) return { path: route.path, source: route }
    } else if (/^preview:\d{1,4}$/.test(id)) {
      const node = this.#resolve(id, routes)
      if (!node.folder) return node
    }
    throw new Error("Unknown image")
  }

  links(route, lines, base = route.root) {
    return fileLinks(base, lines, (path) => {
      const id = this.#node(route, path, false)
      const folder = this.#ids.get(this.#key(route, route.root, true))
      if (!id || !folder) return undefined
      return { ...documentTab({ id, path }), folder }
    })
  }

  document(node, value) {
    if (value.path !== node.path) throw new Error("The document moved")
    const reply = documentReply(node, value)
    const route = node.source ?? node
    if (versionedText(value)) {
      reply.document_id = this.#documentId(route, node.path)
      reply.document_version = value.version
      reply.document_writable = value.writable
    }

    this.#observe?.(node, value, reply)
    const links = this.documentLinks(node, reply.document)
    if (links) reply.links = links
    return reply
  }

  documentLinks(node, text) {
    if (/\.(md|markdown|mdx)$/i.test(node.path))
      return this.links(node.source ?? node, [{ text }], dirname(node.path))
    return undefined
  }

  #documentId(route, path) {
    const key = this.#key(route, path, false)
    if (!this.#documents.has(key)) {
      const digest = randomBytes(32).toString("hex")
      this.#documents.set(key, "document:" + BigInt("0x" + digest).toString())
    }
    return this.#documents.get(key)
  }

  #resolve(id, routes) {
    const node = this.#nodes.get(id)
    if (!node || !Array.from(routes.values()).some((route) => scope(route) === scope(node.source)))
      throw new Error("This checkout is unavailable")
    return node
  }

  owner(id, routes) {
    const node = this.#resolve(id, routes)
    if (!node.folder || node.path !== node.root) throw new Error("Unknown workspace root")
    return rootOwner(node.source)
  }

  request(id, routes) {
    const gallery = /^(media|links):(tree:\d+)$/.exec(id)
    const node = this.#resolve(gallery?.[2] ?? id, routes)
    if (gallery) {
      if (!node.folder || node.path !== node.root) throw new Error("Unknown workspace")
      return (
        "workspaces/" + encodeURIComponent(node.source.workspaceId) + "/" + gallery[1] + "?limit=60"
      )
    }
    if (!node.folder) {
      verifyFolder(node.root)
      return documentRequest(node)
    }
    this.#pending.set(id, folderIdentity(node))
    return "fs/entries?" + new URLSearchParams({ path: node.path, showHidden: true })
  }

  reply(id, value) {
    if (id.startsWith("media:") || id.startsWith("links:")) return galleryPage(id, value)
    const node = this.#nodes.get(id)
    if (node?.folder) this.#clearListing(node)
    if (!node || node.path !== value.path) throw new Error("The target moved")
    if (!node.folder) {
      documentRequest(node)
      return this.document(node, value)
    }
    const identity = folderIdentity(node)
    const expected = this.#pending.get(id)
    this.#pending.delete(id)
    const stable = expected === undefined || expected === identity
    const parent = stable && this.#listedFolder(node, identity)
    const visibleRows = value.entries.filter((entry) => visible(entry, node.path))
    visibleRows.sort((a, b) =>
      a.isDirectory === b.isDirectory
        ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
        : Number(b.isDirectory) - Number(a.isDirectory)
    )
    const entries = []
    const seen = new Set()
    const ambiguous = ambiguousNames(visibleRows)
    for (const item of visibleRows) {
      if (entries.length >= 256) break
      if (seen.has(item.path)) continue
      seen.add(item.path)
      const stamp = listedIdentity(item.path, item.isDirectory)
      const entry = this.#entry(node.source, item)
      if (!entry) break
      if (parent && stamp && !ambiguous.has(item.path))
        this.#remember(parent, entry.id, item, stamp)
      entries.push(entry)
    }
    const reply = {
      route: id,
      ok: true,
      entries,
      truncated: !!value.truncated || entries.length < visibleRows.length
    }
    if (stable) this.#listings.set(reply, { id, identity })
    return reply
  }

  #clearListing(node) {
    const root = this.#ids.get(this.#key(node.source, node.root, true))
    for (const [id, row] of this.#listed) {
      if (row.root === root && row.path.startsWith(node.path + sep)) this.#listed.delete(id)
    }
  }

  #listedFolder(node, identity) {
    if (node.path !== node.root) return this.#listed.get(node.id)

    const { id, path, source } = node
    const row = { id, path, root: id, folder: true, identity, source: { ...source } }
    this.#listed.set(id, row)
    return row
  }

  #remember(parent, id, { path, isDirectory: folder }, identity) {
    const row = { id, path, folder, identity, parent, root: parent.root }
    if (id.startsWith("file:")) row.tab = { ...this.#fileTabs.get(id) }
    this.#listed.set(id, row)
  }

  listedSelection(root, ids) {
    const directory = this.#listed.get(root)
    if (directory?.root !== root) return undefined
    const source = { ...directory.source }
    const rows = new Set()
    const entries = []
    for (const id of ids) {
      const item = this.#listed.get(id)
      if (item?.root !== root || item === directory) return undefined
      for (let row = item; row && !rows.has(row); row = row.parent) rows.add(row)
      entries.push({ id, path: item.path, folder: item.folder, tab: item.tab })
    }

    const current = () => {
      for (const row of rows) {
        if (this.#listed.get(row.id) !== row || this.#pending.has(row.id)) return false
        if (this.#ids.get(this.#key(source, row.path, row.folder)) !== row.id) return false
        if (listedIdentity(row.path, row.folder) !== row.identity) return false
      }
      return true
    }
    return { source, entries, current }
  }

  #entry(source, item) {
    const id = this.#node(source, item.path, item.isDirectory)
    if (!id) return undefined
    if (item.isDirectory) return { id, title: item.name, kind: "folder" }
    return documentTab({ id, path: item.path })
  }

  creationParent(id, reply, routes) {
    const listing = this.#listings.get(reply)
    if (!listing || listing.id !== id || this.#sequence >= nodeLimit) return undefined
    this.#listings.delete(reply)
    const node = this.#resolve(id, routes)
    const source = { ...node.source }
    const root = this.#ids.get(this.#key(source, node.root, true))
    if (!root || node.root !== source.root || !node.path.isWellFormed()) return undefined

    const current = () =>
      this.#nodes.get(id) === node &&
      this.#sequence < nodeLimit &&
      folderIdentity(node) === listing.identity
    const target = (name, folder) => {
      if (!validEntryName(name)) return undefined
      const path = join(node.path, name)
      const entry = () => this.#entry(source, { path, name, isDirectory: folder })
      return { path, entry }
    }
    const move = (from, to) => this.#previewMove(source, routes, from, to)
    return { root, source, current, target, move, path: node.path }
  }

  #previewMove(source, routes, from, to) {
    const owner = scope(source)
    const changes = []
    const obsolete = []
    const registered = []
    for (const route of routes.values()) {
      if (!route.path || route.serverId !== source.serverId) continue
      if (under(route.path, to)) return undefined
      if (!under(route.path, from)) continue
      if (scope(route) !== owner) return undefined
      const path = to + route.path.slice(from.length)
      const previous = this.#key(source, route.path, false)
      const next = this.#key(source, path, false)
      if (this.#documents.has(next)) return undefined
      registered.push({ route, path, previous, next })
    }
    for (const node of this.#nodes.values()) {
      if (node.source.serverId !== source.serverId) continue
      if (under(node.path, to)) {
        const key = this.#key(node.source, node.path, node.folder)
        if (scope(node.source) !== owner || this.#documents.has(key)) return undefined
        obsolete.push({ id: node.id, key })
      }
      if (!under(node.path, from)) continue
      if (scope(node.source) !== owner) return undefined
      const path = to + node.path.slice(from.length)
      const previous = this.#key(source, node.path, node.folder)
      const next = this.#key(source, path, node.folder)
      if (this.#ids.get(previous) !== node.id) return undefined
      changes.push({ node, path, previous, next })
    }
    if (!changes.length && !registered.length) return undefined
    return () => {
      for (const { id, key } of obsolete) {
        this.#ids.delete(key)
        this.#nodes.delete(id)
        this.#pending.delete(id)
        this.#forget?.(id)
      }
      for (const { route, path, previous, next } of registered) {
        if (this.#documents.has(previous)) {
          this.#documents.set(next, this.#documents.get(previous))
          this.#documents.delete(previous)
        }
        if (this.#ids.get(previous) === route.id) {
          this.#ids.delete(previous)
          this.#ids.set(next, route.id)
        }
        this.#forget?.(route.id)
        route.path = path
        if (source.id === route.id) source.path = path
        for (const node of this.#nodes.values())
          if (node.source.id === route.id) node.source.path = path
      }
      for (const { node, path, previous, next } of changes) {
        if (this.#documents.has(previous)) {
          this.#documents.set(next, this.#documents.get(previous))
          this.#documents.delete(previous)
        }
        this.#ids.delete(previous)
        this.#ids.set(next, node.id)
        this.#nodes.set(node.id, { ...node, path })
        this.#pending.delete(node.id)
        this.#forget?.(node.id)
      }
      return changes.filter(({ node }) => !node.folder).map(({ node }) => node.id)
    }
  }
}
