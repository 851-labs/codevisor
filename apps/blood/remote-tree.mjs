import { createHash, randomUUID } from "node:crypto"
import { posix } from "node:path"

import { documentReply, documentTab, textFile } from "./documents.mjs"
import { remoteComparison } from "./git-review.mjs"
import { rootOwner, validEntryName } from "./inspector.mjs"
import { remoteImage } from "./remote-image.mjs"
import { documentEdits } from "./save-document.mjs"
import { imageFile } from "./workspace-image.mjs"
import { verifyTab } from "./workspaces.mjs"

const treeRoute =
  /^@(folder|source):[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

export function treeInfo(route) {
  return route.startsWith("info:@folder:") && treeRead(route.slice(5))
}

export function treeRead(route) {
  return treeRoute.test(route)
}

function ensure(value) {
  if (!value) throw new Error("Remote file unavailable.")
}

function validPath(path) {
  return (
    typeof path === "string" &&
    path.length > 1 &&
    path.isWellFormed() &&
    Buffer.byteLength(path) <= 4096 &&
    path.startsWith("/") &&
    posix.resolve(path) === path &&
    !/[\p{Cc}\\]/u.test(path)
  )
}

function directory(path) {
  return "fs/entries?" + new URLSearchParams({ path, showHidden: true })
}

function document(path) {
  return "fs/document?" + new URLSearchParams({ path })
}

export function imagePath(path) {
  if (typeof path !== "string" || path.length > 12400 || !path.startsWith("fs/file?")) return false
  const value = new URLSearchParams(path.slice(8)).get("path")
  return (
    validPath(value) &&
    imageFile(posix.basename(value)) &&
    path === "fs/file?" + new URLSearchParams({ path: value })
  )
}

export function treePath(path) {
  if (typeof path !== "string" || path.length > 12400 || !path.startsWith("fs/")) return false
  const value = new URLSearchParams(path.slice(path.indexOf("?") + 1)).get("path")
  return (
    validPath(value) &&
    (directory(value) === path || document(value) === path || remoteComparison(path, value))
  )
}

function match(entry, path) {
  return (
    validEntryName(entry?.name) &&
    entry.path === posix.join(path, entry.name) &&
    validPath(entry.path) &&
    typeof entry.isDirectory === "boolean" &&
    entry.isSymbolicLink === false
  )
}

function entries(folder, body) {
  ensure(body?.path === folder.path && Array.isArray(body.entries) && body.entries.length <= 65536)
  const unique = new Map()
  for (const entry of body.entries) {
    if (!validEntryName(entry?.name)) continue
    const key = entry.name.normalize("NFC").toLowerCase()
    unique.set(key, unique.has(key) || !match(entry, folder.path) ? undefined : entry)
  }
  return [...unique.values()].filter(Boolean)
}

function text(node, body, edits) {
  ensure(
    body?.path === node.path && typeof body.content === "string" && body.content.isWellFormed()
  )
  ensure(body.size === Buffer.byteLength(body.content) && body.size <= 131072)
  ensure(createHash("sha256").update(body.content).digest("hex") === body.version)
  const reply = documentReply(node, body)
  if (typeof body.writable === "boolean") {
    reply.document_id = "document:" + BigInt("0x" + node.id.slice(8).replaceAll("-", ""))
    reply.document_version = body.version
    reply.document_writable = body.writable
    edits.observe({ id: node.id, path: node.path }, body, reply)
  } else edits.forget(node.id)
  return reply
}

function gitCheckout(source, listing) {
  const project = listing.projects.find((row) => row.id === source.projectId)
  const local = project?.locations?.filter(
    (row) => row.serverId === source.serverId && row.projectId === source.projectId
  )
  return (
    local?.length === 1 &&
    local[0].isGitRepository === true &&
    !project.isScratch &&
    !project.deletedAt
  )
}

export function remoteTree({ get, current, inspect, transport, retain }) {
  const roots = new Map()
  const nodes = new Map()
  let serial = 0

  function live(ref) {
    const node = nodes.get(ref.id)
    ensure(node && node.path === ref.path && !node.folder)
    verifyTab(node.source, current(node.source.id))
    return node
  }

  const files = {
    read: get,
    signal: transport.signal,
    submit: transport.saveDocument,
    locate(ref) {
      const node = live(ref)
      return {
        endpoint: document(node.path),
        checkout: node.source.id,
        parent: node.parent.id,
        file: node.id
      }
    },
    async inspect(ref) {
      const node = live(ref)
      await transport.checkMachine()
      await inspect(node.source)
      await ancestry(node)
      ensure(live(ref) === node)
    }
  }
  const edits = documentEdits(files)

  function picture(id) {
    const node = nodes.get(id)
    ensure(node && !node.folder && imageFile(posix.basename(node.path)))
    return remoteImage({ id, path: node.path }, { ...files, transport, retain })
  }

  function allocate(source, path, folder, parent) {
    if (nodes.size >= 8192) return undefined
    const depth = parent ? parent.depth + 1 : 0
    const id = (folder ? "@folder:" : "@source:") + randomUUID()
    const node = { id, path, root: source.root, source, folder, parent, depth, children: new Map() }
    nodes.set(id, node)
    return node
  }

  function owner(id, routes, listing, requireGit = true) {
    const node = nodes.get(id)
    ensure(
      node?.folder &&
        !node.parent &&
        node.path === node.root &&
        (!requireGit || gitCheckout(node.source, listing))
    )
    verifyTab(node.source, current(node.source.id))
    verifyTab(node.source, routes.get(node.source.id))
    return rootOwner(node.source)
  }

  function assign(workspace, routes, listing) {
    const main = routes.get(workspace.home?.id)
    for (const tab of [workspace.home, ...workspace.tabs]) {
      const entry = routes.get(tab?.id)
      if (!entry?.checkout || !validPath(entry.root) || entry.workspaceId !== workspace.id) continue
      const shared =
        main &&
        main.workspaceId === entry.workspaceId &&
        main.checkout === entry.checkout &&
        main.root === entry.root &&
        main.projectId === entry.projectId &&
        main.serverId === entry.serverId
      const source = shared ? main : entry
      let node = roots.get(source.id)
      if (!node) {
        node = allocate(source, source.root, true)
        if (!node) continue
        roots.set(source.id, node)
      }
      try {
        verifyTab(node.source, source)
        tab.folder = node.id
        if (gitCheckout(source, listing)) tab.git_folder = true
      } catch {}
    }
  }

  function drop(node) {
    edits.forget(node.id)
    nodes.delete(node.id)
    for (const child of node.children.values()) drop(child)
    node.children.clear()
  }

  function install(node, body) {
    const sorted = entries(node, body).toSorted(
      (a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) ||
        a.name.localeCompare(b.name, "en", { numeric: true })
    )
    const reply = {
      route: node.id,
      ok: true,
      entries: [],
      truncated: !!body.truncated || sorted.length > 256
    }
    const visible = sorted.slice(0, 256)
    const keep = new Map(visible.map((entry) => [entry.path, entry.isDirectory]))
    for (const [path, old] of node.children) {
      if (old.folder === keep.get(path)) continue
      drop(old)
      node.children.delete(path)
    }
    for (const entry of visible) {
      const folder = entry.isDirectory
      const child = node.children.get(entry.path) ?? allocate(node.source, entry.path, folder, node)
      if (!child || child.depth > 24) {
        if (child) drop(child)
        reply.truncated = true
        break
      }
      node.children.set(entry.path, child)
      reply.entries.push(
        folder ? { id: child.id, kind: "folder", title: entry.name } : documentTab(child)
      )
    }
    return reply
  }

  async function ancestry(node) {
    const path = []
    for (let child = node; child.parent; child = child.parent) path.push(child)
    for (const child of path.toReversed()) {
      const parent = child.parent
      ensure(parent.children.get(child.path) === child)
      const result = await get(directory(parent.path))
      const choice = entries(parent, result).find((row) => row.path === child.path)
      ensure(choice && choice.isDirectory === child.folder)
    }
  }

  async function open(id) {
    const node = nodes.get(id)
    ensure(node && (node.folder || textFile(posix.basename(node.path))))
    const token = ++serial
    function check() {
      ensure(token === serial && nodes.get(id) === node)
      verifyTab(node.source, current(node.source.id))
    }
    check()
    await inspect(node.source)
    await ancestry(node)
    check()
    const body = await get(node.folder ? directory(node.path) : document(node.path))
    await ancestry(node)
    await inspect(node.source)
    check()
    return node.folder ? install(node, body) : text(node, body, edits)
  }
  return { assign, open, owner, picture, saveDocument: edits.saveDocument }
}
