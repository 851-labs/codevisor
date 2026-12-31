import { createHash } from "node:crypto"
import { access, copyFile, mkdir, rename, rm, stat } from "node:fs/promises"
import { basename, dirname, join } from "node:path"

import { isOnNetworkDisk, systemDiskHost, type DiskHost } from "@codevisor/worktrees"
import Database from "better-sqlite3"

import { skipLostRevisions } from "./lost-revisions.js"
import { isSameCopy, rememberCopies, rememberedCopies, savedCopyAt } from "./saved-copies.js"

export interface DatabaseHome {
  readonly filename: string
  readonly savedCopy?: string
}

export interface DatabaseHomeOptions {
  readonly machineFolder?: string
  readonly host?: DiskHost
  readonly log?: (line: string) => void
}

export const openDatabaseHome = async (
  path: string,
  {
    machineFolder = "/opt/codevisor",
    host = systemDiskHost,
    log = console.error
  }: DatabaseHomeOptions = {}
): Promise<DatabaseHome> => {
  if (!(await belongsOnMachineDisk(path, machineFolder, host))) return { filename: path }

  const filename = join(machineFolder, "data", folderNameFor(path), basename(path))
  const home = { filename, savedCopy: path }
  try {
    await mkdir(dirname(filename), { recursive: true, mode: 0o700 })
    if (await isCurrent(home)) return home

    await requireSpace(home, host)
    await restore(home)
    return home
  } catch (cause) {
    log(`Could not prepare the database on the machine's disk: ${String(cause)}`)
    return (await exists(filename)) ? home : { filename: path }
  }
}

const belongsOnMachineDisk = async (
  path: string,
  machineFolder: string,
  host: DiskHost
): Promise<boolean> => {
  if (host.platform !== "linux") return false
  if (!(await host.isWritable(machineFolder))) return false
  return (await isOnNetworkDisk(path, host)) && !(await isOnNetworkDisk(machineFolder, host))
}

const folderNameFor = (path: string): string =>
  createHash("sha256").update(path).digest("hex").slice(0, 12)

const isCurrent = async ({ filename, savedCopy }: Required<DatabaseHome>): Promise<boolean> => {
  if (!(await exists(savedCopy))) return true
  if (!(await exists(filename)) || (await exists(`${savedCopy}-wal`))) return false

  const current = await savedCopyAt(savedCopy)
  return (await rememberedCopies(filename)).some((copy) => isSameCopy(copy, current))
}

const spareBytes = 1024 ** 3

const requireSpace = async (
  { filename, savedCopy }: Required<DatabaseHome>,
  host: DiskHost
): Promise<void> => {
  const { size } = await stat(savedCopy)
  const free = await host.freeBytes(dirname(filename))
  if (free === undefined || free < size * 2 + spareBytes) throw new Error("Not enough free space")
}

const restore = async ({ filename, savedCopy }: Required<DatabaseHome>): Promise<void> => {
  const incoming = `${filename}.next`
  await removeDatabase(incoming)
  await foldInLog(savedCopy)
  await copyFile(savedCopy, incoming)
  skipLostRevisions(incoming)

  await removeDatabase(filename)
  await rename(incoming, filename)
  await rememberCopies(filename, [await savedCopyAt(savedCopy)])
}

const foldInLog = async (path: string): Promise<void> => {
  if (!(await exists(`${path}-wal`))) return

  const sqlite = new Database(path)
  try {
    sqlite.pragma("journal_mode = DELETE")
  } finally {
    sqlite.close()
  }
  if (await exists(`${path}-wal`)) throw new Error(`${path} is still in use`)
}

const removeDatabase = async (path: string): Promise<void> => {
  for (const part of ["-wal", "-shm", ""]) await rm(`${path}${part}`, { force: true })
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )
