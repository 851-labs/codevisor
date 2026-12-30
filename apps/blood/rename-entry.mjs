import { lstatSync, realpathSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"

export const renameEntry = {
  route: "@rename-entry",
  status: "renamed",
  fields: ["ticket", "root", "parent", "key", "id", "name"],
  valid: ({ id }) => childId(id),
  prepare: rename
}

export function listedChildren(parent, entries) {
  const byId = new Map()
  const names = new Set()
  for (const row of entries) {
    const id = row?.id
    if (!childId(id)) continue
    names.add(row.title)
    if (byId.has(id)) {
      byId.set(id, undefined)
      continue
    }
    try {
      byId.set(id, listedChild(parent, row))
    } catch {
      byId.set(id, undefined)
    }
  }
  return { byId, names }
}

export function entryIdentity(path, folder, expectedSize) {
  const item = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!item) return undefined
  if (folder) {
    if (!item.isDirectory()) return undefined
  } else if (!item.isFile() || item.nlink !== 1n) return undefined
  if (expectedSize !== undefined && item.size !== expectedSize) return undefined
  if (realpathSync.native(path) !== path) return undefined
  return [item.dev, item.ino, item.birthtimeNs]
}

function childId(id) {
  if (typeof id !== "string") return false
  if (id.startsWith("file:")) return validId(id.slice(5))
  return /^(?:tree|preview):\d{1,4}$/.test(id)
}

function listedChild(parent, row) {
  const { id, kind, title } = row
  if (typeof title !== "string" || !title.isWellFormed()) return undefined
  const folder = kind === "folder"
  const target = parent.target(title, folder)
  if (!target || !isDeepStrictEqual(target.entry(), row)) return undefined
  const identity = entryIdentity(target.path, folder)
  if (!identity) return undefined

  function current() {
    return (
      target.entry()?.id === id && isDeepStrictEqual(identity, entryIdentity(target.path, folder))
    )
  }

  return { name: title, path: target.path, folder, identity, current }
}

function rename(parent, { id, name }) {
  const child = parent.children.byId.get(id)
  if (!child) return { error: "changed" }
  const target = parent.target(name, child.folder)
  if (!target || target.path === child.path) return { error: "invalid" }
  if (parent.children.names.has(name)) return { error: "conflict" }

  const from = child.path
  const to = target.path
  return {
    target,
    paths: [from, to],
    path: "fs/move",
    body: { from, to },
    ready: () => child.current() && Boolean(parent.move(from, to)),
    move: () => parent.move(from, to),
    confirmed: (reply) => isDeepStrictEqual(reply, { path: to }),
    identity: () => movedIdentity(child, to)
  }
}

function movedIdentity(child, to) {
  if (lstatSync(child.path, { throwIfNoEntry: false })) return undefined
  const moved = entryIdentity(to, child.folder)
  if (!isDeepStrictEqual(moved, child.identity)) return undefined
  return moved
}
