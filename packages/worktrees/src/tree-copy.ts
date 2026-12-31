import type { Stats } from "node:fs"
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readlink,
  symlink,
  utimes
} from "node:fs/promises"
import { join } from "node:path"

import { errorCodeOf, removeTree } from "./tree-remove.js"
import { drainDirectories } from "./tree-walk.js"

export interface TreeCopyRequest {
  readonly source: string
  readonly destination: string
  readonly trustBefore?: number | undefined
}

export interface TreeCopyOptions {
  readonly signal?: AbortSignal | undefined
  readonly onBytes?: ((bytes: number) => void) | undefined
}

export const copyTree = async (
  request: TreeCopyRequest,
  options: TreeCopyOptions = {}
): Promise<void> => {
  const source = inodeKey(await lstat(request.source))
  const copy = makeCopy(request, options)
  await drainDirectories("", copy.directory, options.signal)
  await assertStillThere(request.source, source)
  for (const { path, mode } of copy.readOnlyDirectories) await chmod(path, mode)
}

const assertStillThere = async (source: string, original: string): Promise<void> => {
  const stats = await lstat(source).catch(() => undefined)
  if (stats === undefined || inodeKey(stats) !== original) {
    throw new Error("The disk was disconnected while files were being copied.")
  }
}

interface ReadOnlyDirectory {
  readonly path: string
  readonly mode: number
}

interface TreeCopy {
  readonly directory: (relative: string) => Promise<ReadonlyArray<string>>
  readonly readOnlyDirectories: ReadonlyArray<ReadOnlyDirectory>
}

const makeCopy = (request: TreeCopyRequest, options: TreeCopyOptions): TreeCopy => {
  const readOnlyDirectories: ReadOnlyDirectory[] = []
  const firstLinks = new Map<string, string>()

  const file = async (source: string, destination: string, stats: Stats): Promise<void> => {
    if (!(await isSameFile(destination, stats, request.trustBefore))) {
      await replaceFile(source, destination, stats, firstLinks)
    }
    if (stats.nlink > 1) firstLinks.set(inodeKey(stats), destination)
    options.onBytes?.(stats.size)
  }

  const entry = async (source: string, destination: string): Promise<boolean> => {
    const stats = await lstat(source)
    if (stats.isDirectory()) return true
    if (stats.isSymbolicLink()) await copyLink(source, destination)
    if (stats.isFile()) await file(source, destination, stats)
    return false
  }

  const directory = async (relative: string): Promise<ReadonlyArray<string>> => {
    const source = join(request.source, relative)
    const destination = join(request.destination, relative)
    const stats = await unlessMissing(lstat(source))
    if (stats === undefined) return []

    const names = (await unlessMissing(readdir(source))) ?? []
    await prepareDirectory(destination, stats)
    if (!isOwnerWritable(stats))
      readOnlyDirectories.push({ path: destination, mode: modeOf(stats) })
    await removeExtras(destination, new Set(names))

    const children: string[] = []
    for (const name of names) {
      options.signal?.throwIfAborted()
      const isDirectory = await unlessMissing(entry(join(source, name), join(destination, name)))
      if (isDirectory === true) children.push(join(relative, name))
    }
    return children
  }

  return { directory, readOnlyDirectories }
}

const ownerWrite = 0o200
const ownerAccess = 0o700
const permissionBits = 0o7777
const timestampToleranceMs = 2_000

const modeOf = (stats: Stats): number => stats.mode & permissionBits

const isOwnerWritable = (stats: Stats): boolean => (stats.mode & ownerWrite) !== 0

const inodeKey = (stats: Stats): string => `${String(stats.dev)}:${String(stats.ino)}`

const isSameFile = async (
  destination: string,
  source: Stats,
  trustBefore: number | undefined
): Promise<boolean> => {
  if (trustBefore === undefined || source.ctimeMs >= trustBefore) return false
  const copied = await unlessMissing(lstat(destination))
  if (copied === undefined || !copied.isFile()) return false

  return (
    copied.size === source.size &&
    modeOf(copied) === modeOf(source) &&
    Math.abs(copied.mtimeMs - source.mtimeMs) < timestampToleranceMs
  )
}

const replaceFile = async (
  source: string,
  destination: string,
  stats: Stats,
  firstLinks: ReadonlyMap<string, string>
): Promise<void> => {
  await removeTree(destination)
  const linked = firstLinks.get(inodeKey(stats))
  if (linked !== undefined && (await linkFile(linked, destination))) return

  await copyFile(source, destination)
  await chmod(destination, modeOf(stats))
  await utimes(destination, stats.atime, stats.mtime)
}

const linkFile = (existing: string, destination: string): Promise<boolean> =>
  link(existing, destination).then(
    () => true,
    () => false
  )

const copyLink = async (source: string, destination: string): Promise<void> => {
  const target = await readlink(source)
  const existing = await readlink(destination).catch(() => undefined)
  if (existing === target) return

  await removeTree(destination)
  await symlink(target, destination)
}

const prepareDirectory = async (destination: string, source: Stats): Promise<void> => {
  const existing = await unlessMissing(lstat(destination))
  if (existing !== undefined && !existing.isDirectory()) await removeTree(destination)
  if (existing?.isDirectory() !== true) await mkdir(destination, { recursive: true })
  await chmod(destination, modeOf(source) | ownerAccess)
}

const removeExtras = async (destination: string, names: ReadonlySet<string>): Promise<void> => {
  for (const name of await readdir(destination)) {
    if (!names.has(name)) await removeTree(join(destination, name))
  }
}

const unlessMissing = async <A>(work: Promise<A>): Promise<A | undefined> => {
  try {
    return await work
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") return undefined
    throw error
  }
}
