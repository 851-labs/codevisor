import { isUtf8 } from "node:buffer"
import { hash, randomUUID } from "node:crypto"
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { basename, dirname, join } from "node:path"

import { Inspector } from "./inspector.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

const textLimit = 4 * 1024 * 1024
const paneId = "1166d680-bb5a-4912-b078-f34a52d5cc5c"
const changedBeforeSave = "This file changed on the machine. Review the changes before saving."
const changedDuringSave = "This file changed while saving. Your edits are still available."

export async function documentServer(t, options = {}) {
  const { content = "Notes\n", previewContent = "Preview\n", beforePut } = options
  const routes = options.routes ?? {}
  const server = await managedServer(t, { routes, uploadKind: options.uploadKind })
  const { root, pages } = server
  const puts = []

  const path = join(root, options.markdown ? "notes.md" : "notes.txt")
  const previewPath = join(root, "preview.txt")
  writeFileSync(path, content, { flag: "wx", mode: 0o600 })
  writeFileSync(previewPath, previewContent, { flag: "wx", mode: 0o600 })

  const { id: tab, folder } = registerTab(pages, path)
  const entries = [path, previewPath].map(fileEntry)
  routes["GET /v1/fs/entries?" + new URLSearchParams({ path: root, showHidden: true })] = () => ({
    status: 200,
    body: { path: root, entries }
  })
  for (const entry of entries) registerDocument(routes, entry.path, puts, beforePut)

  if (options.markdown) {
    const docs = join(root, "Docs")
    mkdirSync(docs)
    const nested = join(docs, "check.txt")
    writeFileSync(nested, "Nested file\n", { flag: "wx", mode: 0o600 })
    registerDocument(routes, nested, puts, beforePut)
  }
  return { ...server, path, tab, previewPath, folder, puts }
}

function registerTab(pages, path) {
  const navigation = pages.get("/v1/navigation")
  navigation.panes.push({
    ...navigation.panes[0],
    id: paneId,
    title: basename(path),
    paneType: "file",
    resourceKind: "file",
    resourceId: path
  })

  const { workspaces, routes } = projectNavigation(pages.get("/v1/info"), navigation)
  const inspector = new Inspector(workspaces, routes)
  const item = workspaces[0].tabs.find((tab) => routes.get(tab.id)?.path === path)
  inspector.owner(item.folder, routes)
  return item
}

function fileEntry(path) {
  return { path, name: basename(path), isDirectory: false, isSymbolicLink: false }
}

export function registerDocument(routes, path, puts, beforePut) {
  const endpoint = "/v1/fs/document?" + new URLSearchParams({ path })
  routes["GET " + endpoint] = () => snapshot(path)
  routes["PUT " + endpoint] = (body, context) => {
    const { content, version } = body ?? {}
    const put = { path, content, version }
    puts.push(put)

    const valid = typeof content === "string" && typeof version === "string"
    if (!valid)
      return failure(400, "invalid_request", "File contents and the original version are required.")

    const reply = beforePut?.({ ...put }, context)
    return reply ?? save(path, content, version)
  }
}

function snapshot(path) {
  const root = dirname(path)
  if (realpathSync.native(root) !== root) return denied()

  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return failure(404, "not_found", "This file has been moved or deleted.")
  const regular = info.isFile() && info.nlink === 1
  if (!regular) return denied()

  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    const sameFile = file.dev === info.dev && file.ino === info.ino && file.nlink === 1
    if (!sameFile) return denied()

    let bytes = null
    if (file.size <= textLimit) bytes = readFileSync(fd)
    return { status: 200, body: documentBody(path, file, bytes) }
  } finally {
    closeSync(fd)
  }
}

function documentBody(path, file, bytes) {
  const version = bytes === null ? file.size + ":" + file.mtimeMs : hash("sha256", bytes)
  const text = bytes !== null && !bytes.includes(0) && isUtf8(bytes)
  const content = text ? bytes.toString("utf8") : null
  const reason = blockedReason(path, file, content)
  return { path, content, version, size: file.size, writable: reason === null, reason }
}

function blockedReason(path, file, content) {
  if (file.size > textLimit)
    return "This file is too large to edit. The editor supports files up to 4 MB."
  if (content === null) return "This file uses a binary or unsupported text format."
  if (!canWrite(path, file)) return "This file is read-only."
  return null
}

function canWrite(path, file) {
  if ((file.mode & 0o222) === 0) return false
  try {
    accessSync(path, constants.W_OK)
    accessSync(dirname(path), constants.W_OK)
    return true
  } catch {
    return false
  }
}

function save(path, content, version) {
  const bytes = Buffer.from(content, "utf8")
  const editable = bytes.length <= textLimit && !bytes.includes(0)
  if (!editable) return failure(413, "file_too_large", "Save a UTF-8 text file smaller than 4 MB.")

  const refused = saveFailure(path, version, changedBeforeSave)
  if (refused) return refused

  const temporary = join(dirname(path), "." + randomUUID() + ".tmp")
  const mode = lstatSync(path).mode & 0o777
  writeFileSync(temporary, bytes, { flag: "wx", mode })
  try {
    const changed = saveFailure(path, version, changedDuringSave)
    if (changed) return changed
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
  return snapshot(path)
}

function saveFailure(path, version, conflict) {
  const current = snapshot(path)
  if (current.status !== 200) return current
  if (current.body.version !== version) return failure(409, "file_conflict", conflict)
  if (!current.body.writable) return denied(current.body.reason)
  return undefined
}

function denied(reason = "You don’t have permission to access this file.") {
  return failure(403, "permission_denied", reason)
}

function failure(status, code, error) {
  return { status, body: { error, code } }
}
