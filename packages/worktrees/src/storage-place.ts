import { existsSync, lstatSync, readlinkSync } from "node:fs"
import { lstat, mkdir, rename, rm, symlink } from "node:fs/promises"
import { dirname, resolve } from "node:path"

import { errorCodeOf, removeTree } from "./tree-remove.js"

export interface StoragePlace {
  readonly folder: string
  readonly linked: boolean
  readonly connected: boolean
}

export interface StorageSwitch {
  readonly root: string
  readonly destination: string
}

export const storagePlace = (root: string): StoragePlace => {
  const target = linkTarget(root)
  if (target === undefined) return { folder: root, linked: false, connected: true }
  return { folder: target, linked: true, connected: existsSync(target) }
}

export const incomingFolder = (destination: string): string => `${destination}.moving`

export const previousFolder = (root: string): string => {
  const { linked, folder } = storagePlace(root)
  return linked ? folder : outgoingFolder(root)
}

export const switchStorage = async ({ root, destination }: StorageSwitch): Promise<void> => {
  if (destination === root) {
    await rm(root)
    await rename(incomingFolder(root), root)
    return
  }

  await removeReturnLink(destination, root)
  await rename(incomingFolder(destination), destination)
  if (storagePlace(root).linked) {
    await replaceWithLink(root, destination)
    return
  }

  await rename(root, outgoingFolder(root))
  await symlink(destination, root)
}

export const recoverStorage = async (root: string, destination?: string): Promise<void> => {
  if (await exists(root)) {
    if (destination !== undefined) await takeBackUnlinked(root, destination)
    return
  }
  if (await exists(outgoingFolder(root))) return rename(outgoingFolder(root), root)
  if (await exists(incomingFolder(root))) return rename(incomingFolder(root), root)
}

export const leaveReturnLink = async (previous: string, root: string): Promise<void> => {
  await removeTree(previous)
  if (previous !== outgoingFolder(root)) await symlink(root, previous)
}

export const isFreeForStorage = async (destination: string, root: string): Promise<boolean> =>
  !(await exists(destination)) || linkTarget(destination) === root

export const prepareIncoming = async (destination: string): Promise<string> => {
  const incoming = incomingFolder(destination)
  await mkdir(dirname(incoming), { recursive: true })
  return incoming
}

const takeBackUnlinked = async (root: string, destination: string): Promise<void> => {
  if (destination === root || storagePlace(root).folder === destination) return
  if (!(await exists(destination)) || linkTarget(destination) !== undefined) return
  if (await exists(incomingFolder(destination))) return

  await rename(destination, incomingFolder(destination))
}

const outgoingFolder = (root: string): string => `${root}.moved`

const linkTarget = (path: string): string | undefined => {
  try {
    if (!lstatSync(path).isSymbolicLink()) return undefined
    return resolve(dirname(path), readlinkSync(path))
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") return undefined
    throw error
  }
}

const removeReturnLink = async (destination: string, root: string): Promise<void> => {
  if (linkTarget(destination) === root) await rm(destination)
}

const replaceWithLink = async (path: string, target: string): Promise<void> => {
  const replacement = `${path}.link`
  await rm(replacement, { force: true })
  await symlink(target, replacement)
  await rename(replacement, path)
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false
  )
