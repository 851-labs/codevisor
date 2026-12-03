import { lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname } from "node:path"

import type { FsListResponse } from "@codevisor/api"

import { errorCode, FileError } from "./file-error.js"
import { folderEntries } from "./folder-entries.js"
import { claimKeptBothPath } from "./kept-both.js"

export type PathKind = "file" | "folder" | "other"

export interface PathInfo {
  readonly kind: PathKind
  readonly size: number
  readonly mtimeMs: number
}

export const homeDirectory = async (): Promise<string> => homedir()

export const pathInfo = async (path: string): Promise<PathInfo> => {
  const info = await stat(path)
  return { kind: kindOf(info), size: info.size, mtimeMs: info.mtimeMs }
}

const kindOf = (info: { isFile: () => boolean; isDirectory: () => boolean }): PathKind => {
  if (info.isFile()) return "file"
  return info.isDirectory() ? "folder" : "other"
}

export const listFolders = async (
  path: string,
  showHidden: boolean
): Promise<FsListResponse["entries"]> =>
  folderEntries(path, await readdir(path, { withFileTypes: true }), showHidden)

export const makeFolder = async (path: string, keepBoth: boolean): Promise<string> => {
  if (!keepBoth) {
    await mkdir(path, { recursive: true })
    return path
  }
  await mkdir(dirname(path), { recursive: true })
  return claimKeptBothPath(path, "folder", createSingleFolder)
}

const createSingleFolder = async (path: string): Promise<void> => {
  await mkdir(path)
}

export const moveItem = async (from: string, to: string): Promise<string> => {
  await requireFreeDestination(from, to)
  await rename(from, to)
  return to
}

const requireFreeDestination = async (from: string, to: string): Promise<void> => {
  const existing = await lstat(to).catch(() => undefined)
  if (existing === undefined) return
  if (await isSameItem(from, existing)) return
  throw new FileError(`Something is already named ${to}`, "name_taken")
}

const isSameItem = async (
  from: string,
  existing: { readonly dev: number; readonly ino: number }
): Promise<boolean> => {
  const source = await lstat(from).catch(() => undefined)
  return source !== undefined && source.dev === existing.dev && source.ino === existing.ino
}

export const deleteItem = async (path: string): Promise<void> => {
  try {
    await rm(path, { recursive: true })
  } catch (cause) {
    if (errorCode(cause) !== "ENOENT") throw cause
  }
}
