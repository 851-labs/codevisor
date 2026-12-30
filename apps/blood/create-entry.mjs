import { hash, randomBytes } from "node:crypto"
import { lstatSync } from "node:fs"
import { dirname, isAbsolute, resolve, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { projectDetails } from "./details.mjs"
import { importSelection, sourcePaths } from "./import-entries.mjs"
import { validId } from "./records.mjs"
import { entryIdentity, listedChildren, renameEntry } from "./rename-entry.mjs"
import { activeOwner, followPanes, registeredMoves } from "./rename-panes.mjs"
import { trashEntries } from "./trash-entries.mjs"
import { workspaceFileOwner } from "./workspaces.mjs"

const createEntry = {
  route: "@create-entry",
  status: "created",
  fields: ["ticket", "root", "parent", "key", "name", "folder"],
  valid: ({ folder }) => typeof folder === "boolean",
  prepare: creation
}
const tree = /^tree:\d{1,4}$/
const importFields = ["ticket", "root", "parent", "key", "paths"]
const limit = 4096
const maxNameBytes = 255
const emptyVersion = hash("sha256", "")

export function createEntries({
  inspector,
  info,
  routes,
  get,
  write,
  verifyTab,
  recycle,
  upload,
  stopped
}) {
  const offered = new Map()
  const trash = trashEntries({ inspector, info, routes, get, verifyTab, recycle, offered })
  const dispatched = new Set()
  const active = new Map()
  const receipts = new WeakMap()

  function register(id, parent, children) {
    const key = randomBytes(18).toString("base64url")
    const tabs = new Map()
    if (recycle) {
      for (const child of children.byId.keys()) {
        if (child.startsWith("file:")) tabs.set(child, { ...routes.get(child) })
      }
    }
    offered.set(id, { ...parent, key, children, tabs })
    if (offered.size > limit) offered.delete(offered.keys().next().value)
    return key
  }

  function offer(id, reply) {
    try {
      if (!tree.test(id) || reply?.route !== id) return
      offered.delete(id)
      delete reply.create_key
      if (reply.ok !== true || !Array.isArray(reply.entries)) return
      const parent = inspector.creationParent(id, reply, routes)
      if (!parent || !current(parent)) return

      reply.create_key = register(id, parent, listedChildren(parent, reply.entries))
    } catch {}
  }

  function current(parent) {
    try {
      if (!validSource(info, parent.source)) return false
      const source = routes.get(parent.source.id)
      verifyTab(parent.source, source)
      verifyTab(source, parent.source)
      return parent.current()
    } catch {
      return false
    }
  }

  function owner(request, parent, operation, navigation, following) {
    try {
      if (offered.get(request.parent) !== parent) return undefined
      const source = following?.get(parent.source.id)?.tab ?? parent.source
      const result = workspaceFileOwner(
        { info, verifyTab },
        navigation,
        source,
        operation.target.path
      )
      const scope = inspector.owner(request.root, routes)
      if (!source.path) {
        scope.session = source.id
        scope.sessionCreated = source.createdAt
      }
      projectDetails(scope, navigation)
      const identity = ownership(navigation, result, source, operation)
      if (!identity || !current(parent)) return undefined
      if (operation.move && !following) {
        const moves = registeredMoves({ info, routes }, source, navigation, operation.paths)
        if (!moves) return undefined
        identity.moves = moves
      }
      return identity
    } catch {
      return undefined
    }
  }

  function used(ticket) {
    return dispatched.has(ticket) || active.has(ticket)
  }

  function busy(paths) {
    for (const pending of active.values()) {
      if (pending.some((path) => overlaps(path, paths))) return true
    }
    return false
  }

  function dispatch(ticket) {
    dispatched.add(ticket)
    if (dispatched.size > limit) dispatched.delete(dispatched.values().next().value)
  }

  function destination(request) {
    const parent = offered.get(request.parent)
    if (parent?.key === request.key && parent.root === request.root) return parent
    return undefined
  }

  async function importEntries(input, cancelled, progress, signal) {
    let ticket = 0
    const result = (status, count = 0) => ({
      route: "@import-entries",
      ticket,
      ok: status === "imported",
      status,
      count
    })
    try {
      const request = readRequest(input, importFields)
      ticket = request.ticket
      if (!validRequest(request) || used(ticket) || !Array.isArray(request.paths))
        return result("blocked")
      if (typeof write !== "function" || typeof upload !== "function") return result("blocked")
      const paths = sourcePaths(request.paths)
      if (!paths) return result("invalid")
      const parent = destination(request)
      if (!parent || !current(parent)) return result("changed")
      if (busy([parent.path])) return result("blocked")

      const reservation = [parent.path]
      active.set(ticket, reservation)
      const release = () => {
        if (active.get(ticket) === reservation) active.delete(ticket)
      }
      signal?.addEventListener("abort", release, { once: true })
      try {
        const outcome = await importSelection({
          paths,
          directory: parent.path,
          upload,
          progress,
          cancelled: () => signal?.aborted || stopped?.() || cancelled?.(),
          async identify(operation) {
            return owner(request, parent, operation, await get("navigation"))
          },
          dispatch() {
            if (signal?.aborted || active.get(ticket) !== reservation)
              throw new Error("Import cancelled")
            signal?.removeEventListener("abort", release)
            dispatch(ticket)
            parent.key = undefined
          }
        })
        return result(outcome.status, outcome.count)
      } finally {
        signal?.removeEventListener("abort", release)
        release()
      }
    } catch {
      return result("blocked")
    }
  }

  async function edit(input, action) {
    const { route } = action
    let ticket = 0
    const failure = (status) => ({ route, ticket, ok: false, status })
    try {
      const request = readRequest(input, action.fields)
      ticket = request.ticket
      if (
        !validRequest(request) ||
        typeof request.name !== "string" ||
        !action.valid(request) ||
        used(ticket)
      )
        return failure("blocked")
      if (!validName(request.name)) return failure("invalid")

      const parent = destination(request)
      if (!parent) return failure("changed")
      const operation = action.prepare(parent, request)
      if (operation.error) return failure(operation.error)

      const navigation = await get("navigation")
      const before = owner(request, parent, operation, navigation)
      if (!before || parent.key !== request.key) return failure("changed")
      if (used(ticket) || busy(operation.paths)) return failure("blocked")
      if (operation.ready?.() === false) return failure("changed")
      if (lstatSync(operation.target.path, { throwIfNoEntry: false })) return failure("conflict")

      active.set(ticket, operation.paths)
      dispatch(ticket)
      try {
        const result = await publish(request, parent, operation, before)
        if (result.error) return failure(result.error)
        const receipt = { route, ticket, ok: true, entry: result.entry, status: action.status }
        if (result.followed?.length) receipt.followed = result.followed
        receipts.set(receipt, { parent, request, identity: result.identity })
        return receipt
      } finally {
        active.delete(ticket)
      }
    } catch {
      return failure("blocked")
    }
  }

  async function publish(request, parent, operation, before) {
    let result
    try {
      result = await write("POST", operation.path, operation.body)
    } catch (error) {
      return { error: writeFailure(error, operation.path) }
    }

    const uncertain = { error: "unconfirmed" }
    try {
      if (!operation.confirmed(result) || !current(parent)) return uncertain
      const identity = operation.identity()
      if (!identity) return uncertain
      const after = owner(request, parent, operation, await get("navigation"))
      if (!isDeepStrictEqual(before, after)) return uncertain
      if (!isDeepStrictEqual(identity, operation.identity())) return uncertain
      let followed
      if (operation.move) {
        const { moves, ...base } = before
        const currentOwner = (navigation, following) =>
          isDeepStrictEqual(base, owner(request, parent, operation, navigation, following)) &&
          isDeepStrictEqual(identity, operation.identity())
        if (
          !(await followPanes(moves, operation, {
            source: parent.source,
            info,
            get,
            write,
            currentOwner
          }))
        )
          return uncertain
        const commit = operation.move()
        if (!commit) return uncertain
        const previews = commit()
        followed = moves.map((item) => item.id)
        for (const id of previews) if (id !== request.id) followed.push(id)
      }
      const entry = operation.target.entry()
      if (!entry) return uncertain
      return { entry, identity, followed }
    } catch {
      return uncertain
    }
  }

  return {
    offer,
    trash,
    importEntries,
    grant(result) {
      const saved = receipts.get(result)
      if (!saved) return undefined
      receipts.delete(result)
      const { parent, request, identity } = saved
      if (parent !== offered.get(request.parent) || parent.key !== request.key || !current(parent))
        return undefined
      const { id, title } = result.entry
      const next = listedChildren(parent, [result.entry]).byId.get(id)
      if (!next || !isDeepStrictEqual(identity, next.identity)) return undefined
      const { byId, names } = parent.children
      if (request.id) {
        names.delete(byId.get(request.id)?.name)
        byId.delete(request.id)
      }
      names.add(title)
      byId.set(id, next)
      return register(request.parent, parent, parent.children)
    },
    async create(input) {
      return edit(input, createEntry)
    },
    async rename(input) {
      return edit(input, renameEntry)
    }
  }
}

function readRequest(input, fields) {
  const prototype = Object.getPrototypeOf(input)
  if (prototype !== Object.prototype && prototype !== null) return { ticket: 0 }
  const values = Object.getOwnPropertyDescriptors(input)
  const ticket = values.ticket?.value
  if (!Number.isSafeInteger(ticket) || ticket <= 0) return { ticket: 0 }
  if (Reflect.ownKeys(values).length !== fields.length) return { ticket }
  if (!fields.every((field) => Object.hasOwn(values, field))) return { ticket }
  return Object.fromEntries(fields.map((field) => [field, values[field]?.value]))
}

function validRequest(input) {
  return (
    input.ticket > 0 &&
    typeof input.root === "string" &&
    tree.test(input.root) &&
    typeof input.parent === "string" &&
    tree.test(input.parent) &&
    typeof input.key === "string"
  )
}

function validName(name) {
  return (
    name.length <= maxNameBytes &&
    Buffer.byteLength(name) <= maxNameBytes &&
    name.isWellFormed() &&
    name !== "" &&
    name === name.trim() &&
    !/[\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name) &&
    !/^[\p{Default_Ignorable_Code_Point}\p{White_Space}]*(?:\.|$)/u.test(name)
  )
}

function validSource(info, source) {
  if (info.kind !== "local" || source.serverId !== info.id) return false
  if (dirname(source.root) === source.root || /[\p{Cc}\p{Cs}]/u.test(source.root)) return false
  const ids = [source.serverId, source.workspaceId, source.projectId, source.checkout, source.pane]
  if (!ids.every(validId)) return false
  const created = [source.workspaceCreated, source.checkoutCreated, source.createdAt]
  if (source.path === undefined) created.push(source.paneCreated)
  if (!created.every((stamp) => typeof stamp === "string" && stamp.length > 0)) return false
  if (source.path === undefined) return validId(source.id)
  return source.id === "file:" + source.pane
}

function pathKey(path) {
  if (process.platform === "darwin") return path.normalize("NFC").toLowerCase()
  return path
}

function overlaps(root, paths) {
  const key = pathKey(root)
  return paths.some((path) => {
    const other = pathKey(path)
    return other === key || other.startsWith(key + sep) || key.startsWith(other + sep)
  })
}

function nestedOwner(navigation, source, operation) {
  const prefix = pathKey(source.root) + sep
  function claims(row, path) {
    if (row.serverId !== source.serverId || typeof path !== "string" || !isAbsolute(path))
      return false
    const root = resolve(path)
    if (!pathKey(root).startsWith(prefix)) return false
    return overlaps(root, operation.paths) || operation.claimsCopy?.(root, pathKey)
  }

  return (
    navigation.checkouts.some((row) => row.retiredAt == null && claims(row, row.path)) ||
    navigation.workspaces.some((row) => row.isArchived !== true && claims(row, row.rootDirectory))
  )
}

function ownership(navigation, { workspace, checkout }, source, operation) {
  const project = navigation.projects.find((row) => row.id === source.projectId)
  const pane = navigation.panes.find((row) => row.id === source.pane)
  const rows = [project, workspace, checkout, pane]
  if (!source.path) rows.push(navigation.sessions.find((row) => row.id === source.id))
  if (!rows.every((row) => activeOwner(row, source))) return undefined
  if (nestedOwner(navigation, source, operation)) return undefined
  return {
    projectCreated: project.createdAt,
    worktreeId: checkout.worktreeId,
    worktreeName: checkout.worktreeName,
    defaultCheckout: workspace.defaultCheckoutId,
    directory: workspace.rootDirectory,
    paneCheckout: pane.checkoutId,
    resourceServer: pane.resourceServerId
  }
}

function creation(parent, { name, folder }) {
  const target = parent.target(name, folder)
  if (!target) return { error: "invalid" }
  const { path } = target
  return {
    target,
    paths: [path],
    identity: () => entryIdentity(path, folder, folder ? undefined : 0n),
    ...createOperation(path, folder)
  }
}

function createOperation(path, folder) {
  if (folder) {
    return {
      path: "fs/mkdir",
      body: { path },
      confirmed: (reply) => folderCreated(reply, path)
    }
  }
  return {
    path: "fs/document?" + new URLSearchParams({ path }),
    body: { content: "" },
    confirmed: (reply) => emptyDocument(reply, path)
  }
}

function folderCreated(reply, path) {
  if (!reply || typeof reply !== "object" || reply.error !== undefined) return false
  if (reply.ok !== undefined && reply.ok !== true) return false
  if (reply.created !== undefined && reply.created !== true) return false
  return (
    reply.path === path &&
    (reply.isDirectory === undefined || reply.isDirectory === true) &&
    (reply.isSymbolicLink === undefined || reply.isSymbolicLink === false)
  )
}

function emptyDocument(reply, path) {
  return (
    reply?.path === path &&
    reply.content === "" &&
    reply.size === 0 &&
    reply.version === emptyVersion &&
    reply.writable === true &&
    reply.reason === null &&
    reply.error === undefined &&
    (reply.ok === undefined || reply.ok === true)
  )
}

function writeFailure(error, path) {
  if (path === "fs/move" && error?.status === 404) return "changed"
  if (error?.status === 409 || error?.code === "EEXIST") return "conflict"
  if (error?.status === 408) return "unconfirmed"
  if (error?.status >= 400 && error.status < 500) return "blocked"
  return "unconfirmed"
}
