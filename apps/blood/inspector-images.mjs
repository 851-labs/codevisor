import { randomUUID } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { basename } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { containingCheckout } from "./documents.mjs"
import { validId } from "./records.mjs"
import { imageFile, readWorkspaceImage } from "./workspace-image.mjs"
import { projectNavigation, workspaceTabLimit } from "./workspaces.mjs"

const prefix = "@workspace-picture:"
const splitPanes = 2

export function installImageTab(frame, inspector, workspaces, routes) {
  const [name] = frame["open-image"]
  const route = routes.get(frame.tab)
  const owner = workspaces.find((w) => w.id === route?.workspaceId)
  if (
    !route?.path ||
    !owner ||
    owner.archived ||
    owner.tabs.length >= workspaceTabLimit ||
    !owner.tabs.some((tab) => tab.id === frame.tab && tab.kind === "file") ||
    !imageFile(name)
  ) {
    throw new Error("Choose a visible image next to an active workspace file.")
  }
  anchorIdentity(route.path)
  owner.tabs.push(inspector.siblingImage(route, name))
}

function anchorIdentity(path) {
  const meta = lstatSync(path, { bigint: true })
  if (realpathSync.native(path) !== path || !meta.isFile() || meta.nlink !== 1n)
    throw new Error("The file changed.")
  return [meta.dev, meta.ino, meta.size, meta.ctimeNs, meta.mtimeNs].join(":")
}

export function inspectorImages(options) {
  const { inspector, routes, port, signal, frame } = options
  let beforePublish
  let originals
  if (!frame) originals = imageOriginals(options)

  async function open(command) {
    const id = command.slice(prefix.length)
    const { source, path } = inspector.imageSource(id, routes)
    let target
    if (frame) target = frameImage(frame, source, path)
    else target = originals.display(id, source, path)

    async function verify() {
      const listing = await options.get("navigation")
      const owner = imageOwner(options, listing, source, path)
      target.check(listing, owner)
    }

    const image = await readWorkspaceImage({
      root: source.root,
      path,
      verify,
      download,
      retain: target.retain
    })
    if (frame) beforePublish = verify
    return image
  }

  function download(file) {
    const url = new URL("/v1/fs/file", "http://127.0.0.1:" + port)
    url.searchParams.set("path", file)
    return fetch(url, {
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
    })
  }

  return { open, original: originals?.original, verify: () => beforePublish?.() }
}

function imageOwner({ info, verifyTab }, listing, source, path) {
  const fresh = projectNavigation(info, listing)
  verifyTab(source, fresh.routes.get(source.id))
  const workspace = listing.workspaces.find((item) => item.id === source.workspaceId)
  const checkout = containingCheckout(path, workspace, listing.checkouts ?? [])
  if (
    !checkout ||
    checkout.id !== source.checkout ||
    checkout.path !== source.root ||
    checkout.createdAt !== source.checkoutCreated
  )
    throw new Error("The selected checkout changed.")
  return { workspace, checkout }
}

function frameImage(frame, source, path) {
  const sibling = frame["open-image"] !== undefined
  if (sibling && (source.id !== frame.tab || basename(path) !== frame["open-image"][0]))
    throw new Error("The selected image is unavailable.")
  const anchor = sibling && anchorIdentity(source.path)
  const version = anchorIdentity(path)
  return {
    check(listing, { workspace }) {
      if (anchorIdentity(path) !== version) throw new Error("The selected checkout changed.")
      if (!sibling) return
      const open = listing.panes.some(
        (p) => p.workspaceId === workspace.id && p.paneType === "file" && p.resourceId === path
      )
      if (anchorIdentity(source.path) !== anchor || open)
        throw new Error("The selected checkout changed.")
    }
  }
}

function imageOriginals({ routes, signal, verifyTab, eventCursor }) {
  const handles = new Map()
  signal.addEventListener("abort", () => handles.clear(), { once: true })

  function display(id, source, path) {
    const route = routes.get(source.id)
    verifyTab(source, route)
    let owner
    let key

    function check(listing, current) {
      if (routes.get(source.id) !== route || (key && !handles.has(key))) throw unavailable()
      eventCursor = checkedCursor(listing, eventCursor)
      const identity = ownerIdentity(listing, current, source, path)
      if (owner && !isDeepStrictEqual(owner, identity)) throw unavailable()
      owner ??= identity
    }

    function retain(read) {
      signal.throwIfAborted()
      for (const [previous, handle] of handles) {
        if (handle.id === id) handles.delete(previous)
      }
      if (handles.size >= splitPanes) handles.delete(handles.keys().next().value)
      key = randomUUID()
      handles.set(key, { id, read })
      return key
    }

    return { check, retain }
  }

  async function original(key) {
    const handle = handles.get(key)
    if (!handle) throw unavailable()
    try {
      const bytes = await handle.read()
      if (handles.get(key) !== handle) throw unavailable()
      return bytes
    } catch {
      throw unavailable()
    }
  }

  return { display, original }
}

function checkedCursor(listing, previous) {
  const { eventCursor, deleted } = listing
  if (!Number.isSafeInteger(previous) || previous < 0) throw unavailable()
  if (!Number.isSafeInteger(eventCursor) || eventCursor < previous || deleted !== undefined)
    throw unavailable()
  return eventCursor
}

function ownerIdentity(listing, { workspace, checkout }, source, path) {
  const project = listing.projects.find((row) => row.id === source.projectId)
  const pane = listing.panes.find((row) => row.id === source.pane)
  const owners = [project, workspace, checkout, pane]
  if (!source.path) owners.push(listing.sessions.find((row) => row.id === source.id))
  if (!owners.every((row) => activeOwner(row, source))) throw unavailable()
  if (!matchesWorkspace(workspace, checkout)) throw unavailable()
  if (listing.panes.some((row) => conflictingPane(row, source, path))) throw unavailable()

  return {
    projectCreated: project.createdAt,
    paneCreated: pane.createdAt,
    paneCheckout: pane.checkoutId,
    resourceServer: pane.resourceServerId,
    defaultCheckout: workspace.defaultCheckoutId,
    directory: workspace.rootDirectory,
    worktreeId: checkout.worktreeId,
    worktreeName: checkout.worktreeName
  }
}

function activeOwner(row, source) {
  return (
    typeof row?.createdAt === "string" &&
    Number.isFinite(Date.parse(row.createdAt)) &&
    (row.serverId === undefined || row.serverId === source.serverId) &&
    (row.projectId === undefined || row.projectId === source.projectId) &&
    (row.workspaceId === undefined || row.workspaceId === source.workspaceId) &&
    (row.isArchived === undefined || row.isArchived === false) &&
    row.archivedAt == null &&
    row.retiredAt == null &&
    row.deletedAt == null &&
    (row.enabled === undefined || row.enabled === true) &&
    (row.disabled === undefined || row.disabled === false)
  )
}

function matchesWorkspace(workspace, checkout) {
  if (checkout.worktreeId != null && !validId(checkout.worktreeId)) return false
  if (checkout.worktreeName != null && checkout.worktreeName !== basename(checkout.path))
    return false
  if (workspace.defaultCheckoutId == null) return true
  if (!validId(workspace.defaultCheckoutId)) return false
  if (workspace.rootDirectory == null) return true
  return (
    (workspace.defaultCheckoutId === checkout.id) === (workspace.rootDirectory === checkout.path)
  )
}

function conflictingPane(row, source, path) {
  return (
    row.workspaceId === source.workspaceId &&
    row.paneType === "file" &&
    row.resourceId === path &&
    row.id !== source.pane
  )
}

function unavailable() {
  return new Error("Image unavailable")
}
