import { extname, join, sep } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { importSources } from "./import-sources.mjs"
import { entryIdentity } from "./rename-entry.mjs"

const maxRoots = 64
const maxCopy = 10000

export function sourcePaths(paths) {
  if (!paths.length || paths.length > maxRoots) return undefined
  if (Reflect.ownKeys(paths).length !== paths.length + 1) return undefined
  const selected = []
  for (let index = 0; index < paths.length; index++) {
    const path = Object.getOwnPropertyDescriptor(paths, index)?.value
    if (typeof path !== "string") return undefined
    selected.push(path)
  }
  return selected
}

export async function importSelection(context) {
  const { paths, directory, cancelled } = context
  if (cancelled()) return { status: "cancelled", count: 0 }

  let plan
  try {
    plan = await importSources(paths, directory, cancelled)
  } catch {
    return { status: cancelled() ? "cancelled" : "invalid", count: 0 }
  }
  if (cancelled()) return { status: "cancelled", count: 0 }
  if (!plan.entries.length) return { status: "empty", count: 0 }

  const roots = plan.entries.filter((entry) => entry.parent === -1)
  const owner = await context.identify(destinations(directory, roots))
  if (cancelled()) return { status: "cancelled", count: 0 }
  if (!owner) return { status: "changed", count: 0 }

  const folders = new Map([[-1, { path: directory }]])
  const batch = { ...context, plan, owner, folders, count: 0, dispatched: false }
  try {
    for (const entry of plan.entries) {
      if (cancelled() || !(await transfer(batch, entry))) return interrupted(batch)
      batch.count++
      batch.progress?.()
    }
    return { status: "imported", count: batch.count }
  } catch {
    return interrupted(batch)
  }
}

function interrupted({ dispatched, count, cancelled }) {
  if (dispatched) return { status: "unconfirmed", count }
  if (cancelled()) return { status: "cancelled", count }
  return { status: "changed", count }
}

async function transfer(batch, entry) {
  const parent = batch.folders.get(entry.parent)
  const operation = destinations(parent.path, [entry])
  let handle
  if (!entry.folder) handle = await batch.plan.open(entry.index)
  try {
    if (!(await authorized(batch, parent, operation))) return false
    const actual = await send(batch, entry, parent, operation, handle)
    return await confirm(batch, entry, parent, operation.target.path, actual)
  } finally {
    if (handle) await handle.close()
  }
}

async function authorized(batch, parent, operation) {
  if (batch.cancelled()) return false
  const identity = await batch.identify(operation)
  return !batch.cancelled() && current(parent) && isDeepStrictEqual(batch.owner, identity)
}

async function confirm(batch, entry, parent, path, actual) {
  if (actual !== path && !numberedCopy(path, actual, entry.folder)) return false
  const size = entry.folder ? undefined : BigInt(entry.size)
  const written = entryIdentity(actual, entry.folder, size)
  if (!written) return false

  const operation = { target: { path: actual }, paths: [path, actual] }
  if (!(await authorized(batch, parent, operation))) return false
  if (!isDeepStrictEqual(written, entryIdentity(actual, entry.folder, size))) return false
  if (entry.folder) batch.folders.set(entry.index, { path: actual, identity: written, parent })
  return true
}

async function send(batch, entry, parent, operation, handle) {
  const { plan, cancelled, upload } = batch
  let active = true
  async function verify() {
    if (!active || cancelled()) return false
    try {
      await plan.verify(entry.index)
      if ((await authorized(batch, parent, operation)) && active) return true
    } catch {}
    active = false
    return false
  }

  if (!batch.dispatched) {
    batch.dispatch()
    batch.dispatched = true
  }
  try {
    const actual = await upload({ path: operation.target.path, handle, size: entry.size, verify })
    if (active) return actual
    return undefined
  } finally {
    active = false
  }
}

function current(folder) {
  for (let item = folder; item.identity; item = item.parent) {
    if (!isDeepStrictEqual(item.identity, entryIdentity(item.path, true))) return false
  }
  return true
}

function destinations(directory, entries) {
  const paths = entries.map((entry) => join(directory, entry.name))
  return {
    target: { path: paths[0] },
    paths,
    claimsCopy(root, key) {
      const prefix = key(directory) + sep
      const claim = key(root)
      if (!claim.startsWith(prefix)) return false
      const child = claim.slice(prefix.length).split(sep, 1)[0]
      return entries.some((entry) => numberedCopy(key(entry.name), child, entry.folder))
    }
  }
}

function numberedCopy(path, actual, folder) {
  if (typeof actual !== "string") return false
  const extension = folder ? "" : extname(path)
  const stem = path.slice(0, path.length - extension.length)
  const number = Number(actual.slice(stem.length + 1, actual.length - extension.length))
  if (!Number.isInteger(number) || number < 2 || number > maxCopy) return false
  return actual === stem + " " + number + extension
}
