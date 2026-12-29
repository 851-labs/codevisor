import { createHmac, randomUUID } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { dirname, join } from "node:path"

import { documentReply, documentRequest, documentTab, localCheckout } from "./documents.mjs"
import { galleryPage } from "./gallery.mjs"
import { fileLinks } from "./links.mjs"

export function chatCheckout(pane, session, workspace, checkouts) {
  const id = pane.checkoutId ?? session.checkoutId ?? workspace.defaultCheckoutId
  if (session.checkoutId != null && id !== session.checkoutId) return undefined

  const candidate = localCheckout(workspace, checkouts, id)
  if (!candidate) return undefined
  if (session.cwd != null && session.cwd !== candidate.path) return undefined
  return { root: candidate.path, checkout: id, checkoutCreated: candidate.createdAt }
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
  const name = entry?.name
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 255 &&
    !name.startsWith(".") &&
    !/[\\/:\p{Cc}]/u.test(name) &&
    entry.path === join(parent, name) &&
    typeof entry.isDirectory === "boolean" &&
    !entry.isSymbolicLink
  )
}

function verifyFolder(path) {
  if (realpathSync.native(path) !== path || !lstatSync(path).isDirectory())
    throw new Error("The folder moved")
}

export class Inspector {
  #nodes = new Map()
  #ids = new Map()
  #documentKey = randomUUID()

  #observe

  constructor(workspaces, routes, observe) {
    this.#observe = observe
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
        if (route.path) this.#ids.set(this.#key(route, route.path, false), tab.id)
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
    if (this.#nodes.size >= 4096) return undefined
    const id = (folder ? "tree:" : "preview:") + this.#nodes.size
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
    const digest = createHmac("sha256", this.#documentKey).update(key).digest("hex")
    return "document:" + BigInt("0x" + digest).toString()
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
    const source = node.source
    return {
      server: source.serverId,
      workspace: source.workspaceId,
      project: source.projectId,
      workspaceCreated: source.workspaceCreated,
      checkout: source.checkout,
      checkoutCreated: source.checkoutCreated
    }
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
    verifyFolder(node.root)
    if (!node.folder) return documentRequest(node)
    verifyFolder(node.path)
    return "fs/entries?" + new URLSearchParams({ path: node.path })
  }

  reply(id, value) {
    if (id.startsWith("media:") || id.startsWith("links:")) return galleryPage(id, value)
    const node = this.#nodes.get(id)
    if (!node || node.path !== value.path) throw new Error("The target moved")
    if (!node.folder) {
      documentRequest(node)
      return this.document(node, value)
    }
    verifyFolder(node.path)
    const visibleRows = value.entries.filter((entry) => visible(entry, node.path))
    visibleRows.sort((a, b) =>
      a.isDirectory === b.isDirectory
        ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
        : Number(b.isDirectory) - Number(a.isDirectory)
    )
    const entries = []
    const seen = new Set()
    for (const item of visibleRows) {
      if (entries.length >= 256) break
      if (seen.has(item.path)) continue
      seen.add(item.path)
      const child = this.#node(node.source, item.path, item.isDirectory)
      if (!child) break
      entries.push(
        item.isDirectory
          ? { id: child, title: item.name, kind: "folder" }
          : { ...documentTab({ path: item.path }), id: child }
      )
    }
    return {
      route: id,
      ok: true,
      entries,
      truncated: !!value.truncated || entries.length < visibleRows.length
    }
  }
}
