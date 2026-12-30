import { constants } from "node:fs"
import { open, readdir } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, resolve } from "node:path/posix"

import { listImportFolder } from "./recycle.mjs"

const maxRoots = 64
const maxEntries = 2048
const maxLevels = 32
const maxFileBytes = 500 * 1024 * 1024
const maxTotalBytes = 2 * 1024 * 1024 * 1024
const big = { bigint: true }
const readOnly = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY
const darwinNoFollowAny = 0x20000000
const darwinEventOnly = 0x8000
const linuxPath = 0x200000
const metadata = process.platform === "darwin" ? darwinEventOnly : linuxPath

export async function importSources(paths, destination, cancelled = () => false) {
  if (!Array.isArray(paths) || !paths.length || paths.length > maxRoots)
    throw new Error("Choose between 1 and 64 files or folders")

  const selected = Array.from(paths, checkedPath)
  function check() {
    if (cancelled()) throw new Error("Import cancelled")
  }
  check()
  const target = await directories(checkedPath(destination), check)
  const roots = await droppedRoots(selected, target, check)
  const plan = { items: [], seen: new Set(), bytes: 0, skipped: 0, check }
  for (const root of roots) await visit(plan, root, -1, 1)

  for (const item of plan.items.toReversed()) await checkRevision(item, check)
  for (const root of roots) await checkDirectories(root.parents, check)
  await checkDirectories(target, check)

  check()
  return selection(plan.items, plan.skipped, target, check)
}

function selection(items, skipped, target, check) {
  async function verify(index) {
    const item = itemAt(items, index)
    await checkDirectories(target, check)
    await checkDirectories(item.parents, check)
    await checkBranch(items, item, check)
    check()
  }

  return {
    entries: items.map(({ entry }) => entry),
    skipped,
    verify,
    async open(index) {
      const item = itemAt(items, index)
      if (item.entry.folder) throw new Error("Choose a file")

      await verify(index)
      const file = await guardedOpen(item.path, readOnly)
      try {
        await verify(index)
        matchRevision(item.stat, await file.stat(big))
        return file
      } catch (error) {
        await file.close()
        throw error
      }
    }
  }
}

function checkedPath(path) {
  if (
    typeof path !== "string" ||
    !path.isWellFormed() ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    /[\\\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path)
  )
    throw new Error("Choose a canonical local path")
  return path
}

async function directories(path, check) {
  const chain = []
  for (let current = path; current !== "/"; current = dirname(current)) chain.unshift(current)
  const parents = []
  for (const folder of chain) {
    check()
    const stat = await inspect(folder)
    if (!stat.isDirectory()) throw new Error("Expected a local folder")
    parents.push({ path: folder, stat })
  }
  return parents
}

async function droppedRoots(paths, target, check) {
  const roots = []
  for (const path of paths) {
    if (path === "/") throw new Error("Choose a file or folder below the filesystem root")
    const parents = await directories(dirname(path), check)
    check()
    const stat = await inspect(path)
    if (contains(target, stat)) throw new Error("Cannot import a folder into itself")
    for (const root of roots) {
      if (
        sameIdentity(root.stat, stat) ||
        contains(root.parents, stat) ||
        contains(parents, root.stat)
      )
        throw new Error("Choose separate sources")
    }
    roots.push({ path, stat, parents })
  }
  return roots
}

function contains(chain, stat) {
  return chain.some((parent) => sameIdentity(parent.stat, stat))
}

async function visit(plan, source, parent, level) {
  plan.check()
  const { path, stat, parents } = source
  const name = basename(path)
  if (name === ".DS_Store") return
  if (path.split("/").some((part) => part.toLowerCase() === ".git")) {
    plan.skipped++
    return
  }

  const folder = stat.isDirectory()
  const size = folder ? 0 : Number(stat.size)
  const index = plan.items.length
  reserve(plan, stat, size, level)
  const entry = Object.freeze({ index, parent, path, name, folder, size })
  const item = { entry, path, stat, parents }
  plan.items.push(item)
  if (!folder) return

  item.names = await listedNames(item)
  for (const child of item.names) {
    plan.check()
    const childPath = checkedPath(join(path, child))
    const childStat = await inspect(childPath)
    await visit(plan, { path: childPath, stat: childStat, parents }, index, level + 1)
  }
  item.end = plan.items.length
}

function reserve(plan, stat, size, level) {
  if (level > maxLevels) throw new Error("Too many folder levels")
  if (plan.items.length >= maxEntries) throw new Error("Too many entries")
  if (size > maxFileBytes) throw new Error("File exceeds 500 MiB")
  plan.bytes += size
  if (plan.bytes > maxTotalBytes) throw new Error("Selection exceeds 2 GiB")

  const key = stat.dev + ":" + stat.ino
  if (plan.seen.has(key)) throw new Error("Repeated source")
  plan.seen.add(key)
}

function itemAt(items, index) {
  if (!Number.isInteger(index) || index < 0 || index >= items.length)
    throw new Error("Invalid import index")
  return items[index]
}

async function checkBranch(items, item, check) {
  const chain = []
  for (let current = item; current; current = items[current.entry.parent]) chain.unshift(current)
  for (const ancestor of chain) await checkRevision(ancestor, check)
  if (!item.entry.folder) return

  check()
  const names = await listedNames(item)
  if (names.length !== item.names.length || names.some((name, i) => name !== item.names[i]))
    throw new Error("Folder contents changed")
  for (let i = item.entry.index + 1; i < item.end; i++) await checkRevision(items[i], check)
  await checkRevision(item, check)
}

async function checkDirectories(chain, check) {
  for (const { path, stat } of chain) {
    check()
    if (!sameIdentity(stat, await inspect(path))) throw new Error("Parent folder changed")
  }
}

async function checkRevision({ path, stat }, check) {
  check()
  matchRevision(stat, await inspect(path))
}

function sameIdentity(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function matchRevision(a, b) {
  if (
    !sameIdentity(a, b) ||
    a.isDirectory() !== b.isDirectory() ||
    a.isFile() !== b.isFile() ||
    a.size !== b.size ||
    a.mtimeNs !== b.mtimeNs ||
    a.ctimeNs !== b.ctimeNs
  )
    throw new Error("Import source changed")
}

async function inspect(path) {
  const file = await guardedOpen(path, metadata | constants.O_NONBLOCK)
  try {
    const stat = await file.stat(big)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error("Expected a regular file or folder")
    return stat
  } finally {
    await file.close()
  }
}

async function guardedOpen(path, flags) {
  if (process.platform === "darwin") return open(path, flags | darwinNoFollowAny)
  if (process.platform !== "linux") throw new Error("Unsupported import platform")

  const mode = flags | constants.O_NOFOLLOW
  if (dirname(path) === "/") return open(path, mode)
  const parent = await guardedOpen(dirname(path), linuxPath | constants.O_DIRECTORY)
  try {
    return await open(join(descriptor(parent), basename(path)), mode)
  } finally {
    await parent.close()
  }
}

function descriptor(file) {
  return "/proc/self/fd/" + file.fd
}

async function listedNames(item) {
  const folder = await guardedOpen(item.path, readOnly | constants.O_DIRECTORY)
  try {
    matchRevision(item.stat, await folder.stat(big))
    const names = await directoryNames(folder)
    matchRevision(item.stat, await folder.stat(big))
    return names.map(decode).toSorted()
  } finally {
    await folder.close()
  }
}

async function directoryNames(folder) {
  if (process.platform === "linux") return readdir(descriptor(folder), { encoding: "buffer" })
  return listImportFolder(folder.fd)
}

function decode(bytes) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
}
