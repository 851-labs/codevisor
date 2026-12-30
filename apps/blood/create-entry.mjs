import { hash, randomBytes } from "node:crypto"
import { lstatSync, realpathSync } from "node:fs"
import { dirname } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { projectDetails } from "./details.mjs"
import { validId } from "./records.mjs"
import { workspaceFileOwner } from "./workspaces.mjs"

const route = "@create-entry"
const fields = ["ticket", "root", "parent", "key", "name", "folder"]
const tree = /^tree:\d{1,4}$/
const limit = 4096
const maxNameBytes = 255
const emptyVersion = hash("sha256", "")

export function createEntries({ inspector, info, routes, get, write, verifyTab }) {
  const offered = new Map()
  const dispatched = new Set()
  const active = new Set()

  function offer(id, reply) {
    try {
      if (!tree.test(id) || reply?.route !== id) return
      offered.delete(id)
      delete reply.create_key
      if (reply.ok !== true || !Array.isArray(reply.entries)) return
      const parent = inspector.creationParent(id, reply, routes)
      if (!parent || !current(parent)) return

      const key = randomBytes(18).toString("base64url")
      reply.create_key = key
      offered.set(id, { ...parent, key })
      if (offered.size > limit) offered.delete(offered.keys().next().value)
    } catch {}
  }

  function current(parent) {
    if (!validSource(info, parent.source)) return false
    const source = routes.get(parent.source.id)
    verifyTab(parent.source, source)
    verifyTab(source, parent.source)
    return parent.current()
  }

  function owner(request, parent, path, navigation) {
    try {
      if (offered.get(request.parent) !== parent) return undefined
      const { source } = parent
      const result = workspaceFileOwner({ info, verifyTab }, navigation, source, path)
      const scope = inspector.owner(request.root, routes)
      if (!source.path) {
        scope.session = source.id
        scope.sessionCreated = source.createdAt
      }
      projectDetails(scope, navigation)
      const identity = ownership(navigation, result, source, path)
      if (!current(parent)) return undefined
      return identity
    } catch {
      return undefined
    }
  }

  async function create(input) {
    let ticket = 0
    const failure = (status) => ({ route, ticket, ok: false, status })
    try {
      const request = readRequest(input)
      ticket = request.ticket
      if (!validRequest(request) || dispatched.has(ticket)) return failure("blocked")
      if (!validName(request.name)) return failure("invalid")

      const parent = offered.get(request.parent)
      if (!parent || parent.key !== request.key || parent.root !== request.root)
        return failure("changed")
      const target = parent.target(request.name, request.folder)
      if (!target) return failure("invalid")

      const navigation = await get("navigation")
      const before = owner(request, parent, target.path, navigation)
      if (!before) return failure("changed")
      if (active.has(target.path) || dispatched.has(ticket)) return failure("blocked")
      if (lstatSync(target.path, { throwIfNoEntry: false })) return failure("conflict")

      active.add(target.path)
      dispatched.add(ticket)
      if (dispatched.size > limit) dispatched.delete(dispatched.values().next().value)
      try {
        return await publish(request, parent, target, before, failure)
      } finally {
        active.delete(target.path)
      }
    } catch {
      return failure("blocked")
    }
  }

  async function publish(request, parent, target, before, failure) {
    const { path } = target
    const operation = creation(path, request.folder)
    let result
    try {
      result = await write("POST", operation.path, operation.body)
    } catch (error) {
      return failure(writeFailure(error))
    }

    try {
      const confirmed = operation.confirmed(result) && current(parent)
      const created = confirmed && createdIdentity(path, request.folder)
      const after = owner(request, parent, path, await get("navigation"))
      if (!created || !isDeepStrictEqual(before, after)) return failure("unconfirmed")
      if (!isDeepStrictEqual(created, createdIdentity(path, request.folder)))
        return failure("unconfirmed")
      const entry = target.entry()
      if (!entry) return failure("unconfirmed")
      return { route, ticket: request.ticket, ok: true, entry, status: "created" }
    } catch {
      return failure("unconfirmed")
    }
  }

  return { offer, create }
}

function readRequest(input) {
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
    typeof input.key === "string" &&
    typeof input.name === "string" &&
    typeof input.folder === "boolean"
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

function ownership(navigation, { workspace, checkout }, source, path) {
  const project = navigation.projects.find((row) => row.id === source.projectId)
  const pane = navigation.panes.find((row) => row.id === source.pane)
  const rows = [project, workspace, checkout, pane]
  if (!source.path) rows.push(navigation.sessions.find((row) => row.id === source.id))
  if (!rows.every((row) => activeOwner(row, source))) return undefined
  if (
    navigation.checkouts.some(
      (row) => row.serverId === source.serverId && row.retiredAt == null && row.path === path
    )
  )
    return undefined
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

function activeOwner(row, source) {
  return (
    row &&
    (row.serverId === undefined || row.serverId === source.serverId) &&
    (row.projectId === undefined || row.projectId === source.projectId) &&
    (row.workspaceId === undefined || row.workspaceId === source.workspaceId) &&
    (row.isArchived === undefined || row.isArchived === false) &&
    row.archivedAt == null &&
    row.deletedAt == null &&
    row.retiredAt == null &&
    !row.deleted &&
    !row.isDeleted &&
    !row.blocked &&
    (row.isActive === undefined || row.isActive === true) &&
    (row.enabled === undefined || row.enabled === true) &&
    (row.disabled === undefined || row.disabled === false)
  )
}

function creation(path, folder) {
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

function createdIdentity(path, folder) {
  const item = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!item) return undefined
  if (folder) {
    if (!item.isDirectory()) return undefined
  } else if (!item.isFile() || item.nlink !== 1n || item.size !== 0n) return undefined
  if (realpathSync.native(path) !== path) return undefined
  return [item.dev, item.ino, item.birthtimeNs]
}

function writeFailure(error) {
  if (error?.status === 409 || error?.code === "EEXIST") return "conflict"
  if (error?.status === 408) return "unconfirmed"
  if (error?.status >= 400 && error.status < 500) return "blocked"
  return "unconfirmed"
}
