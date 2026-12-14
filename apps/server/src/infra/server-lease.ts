import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import Database from "better-sqlite3"
import lockfile from "proper-lockfile"

import { field, stringField } from "../unknown-values.js"

export interface ServerLeaseOwner {
  readonly bootId: string
  readonly pid: number
  readonly databasePath: string
  readonly appOwned: boolean
  readonly startedAt: string
}

export interface ServerLease {
  readonly owner: ServerLeaseOwner
  readonly release: () => Promise<void>
}

export interface ServerLeaseOptions {
  readonly bootId: string
  readonly appOwned: boolean
  readonly waitForOwnership?: boolean
  readonly pid?: number
  readonly now?: () => Date
  readonly isAlive?: (pid: number) => boolean
  readonly onLost?: (reason: string) => void
  readonly checkIntervalMilliseconds?: number
}

const ownerPath = (databasePath: string): string => `${databasePath}.server-owner.json`
const ownershipPath = (databasePath: string): string => `${databasePath}.server-lock`
const legacyLockPath = (databasePath: string): string => `${databasePath}.lock`

const OWNERSHIP_WAIT_MS = 17_000
const OWNERSHIP_RETRY_MS = 200
const LEGACY_STALE_MS = 5_000
const OWNERSHIP_CHECK_MS = 1_000

const BEGIN_EXCLUSIVE = "begin exclusive"
const ROLLBACK = "rollback"

const processIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return field(cause, "code") === "EPERM"
  }
}

const readOwner = (databasePath: string): unknown => {
  try {
    return JSON.parse(readFileSync(ownerPath(databasePath), "utf8"))
  } catch {
    return undefined
  }
}

const ownerDescription = (databasePath: string): string | undefined => {
  const owner = readOwner(databasePath)
  if (owner === undefined) return undefined
  const pid = field(owner, "pid")
  const bootId = stringField(owner, "bootId")
  const holder = typeof pid === "number" ? `pid ${pid}` : "an unknown process"
  const boot = bootId === undefined ? "" : `, boot ${bootId}`
  return `${holder}${boot}`
}

const ownedElsewhere = (databasePath: string, cause?: unknown): Error => {
  const current = ownerDescription(databasePath)
  const detail = current === undefined ? "" : ` (${current})`
  return new Error(`Another Codevisor server owns ${databasePath}${detail}`, { cause })
}

const isBusy = (cause: unknown): boolean => {
  const code = field(cause, "code")
  return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED"
}

const inodeOf = (path: string): number | undefined => {
  try {
    return statSync(path).ino
  } catch {
    return undefined
  }
}

const claimOwnership = async (databasePath: string, wait: boolean): Promise<Database.Database> => {
  const deadline = Date.now() + (wait ? OWNERSHIP_WAIT_MS : 0)
  for (;;) {
    const handle = new Database(ownershipPath(databasePath), { timeout: 0 })
    try {
      handle.pragma("journal_mode = MEMORY")
      handle.exec(BEGIN_EXCLUSIVE)
      return handle
    } catch (cause) {
      handle.close()
      if (!isBusy(cause) || Date.now() >= deadline) throw ownedElsewhere(databasePath, cause)
      await sleep(OWNERSHIP_RETRY_MS)
    }
  }
}

const clearDeadLegacyLock = (databasePath: string, isAlive: (pid: number) => boolean): void => {
  const pid = field(readOwner(databasePath), "pid")
  if (typeof pid === "number" && pid !== process.pid && isAlive(pid)) return
  rmSync(legacyLockPath(databasePath), { recursive: true, force: true })
}

export const acquireServerLease = async (
  databasePath: string,
  options: ServerLeaseOptions
): Promise<ServerLease> => {
  mkdirSync(dirname(databasePath), { recursive: true })
  const isAlive = options.isAlive ?? processIsAlive
  const owner: ServerLeaseOwner = {
    bootId: options.bootId,
    pid: options.pid ?? process.pid,
    databasePath,
    appOwned: options.appOwned,
    startedAt: (options.now?.() ?? new Date()).toISOString()
  }

  const ownership = await claimOwnership(databasePath, options.waitForOwnership === true)
  const ownershipInode = inodeOf(ownershipPath(databasePath))
  let lost = false
  const loseOwnership = (reason: string): void => {
    if (lost) return
    lost = true
    options.onLost?.(reason)
  }

  let unlockLegacy: (() => Promise<void>) | undefined
  const lockLegacy = async (retries: lockfile.LockOptions["retries"]): Promise<void> => {
    clearDeadLegacyLock(databasePath, isAlive)
    unlockLegacy = await lockfile.lock(databasePath, {
      realpath: false,
      retries,
      stale: LEGACY_STALE_MS,
      update: 1_000,
      onCompromised: () => {
        if (!released) void lockLegacy(0).catch(() => undefined)
      }
    })
  }
  let released = false
  try {
    await lockLegacy(
      options.waitForOwnership === true
        ? { retries: 70, factor: 1, minTimeout: 100, maxTimeout: 250, randomize: true }
        : 0
    )
  } catch (cause) {
    ownership.exec(ROLLBACK)
    ownership.close()
    throw ownedElsewhere(databasePath, cause)
  }

  writeFileSync(ownerPath(databasePath), `${JSON.stringify(owner, undefined, 2)}\n`, "utf8")

  const check = setInterval(() => {
    const current = readOwner(databasePath)
    const bootId = field(current, "bootId")
    if (current !== undefined && bootId !== owner.bootId) {
      loseOwnership(`another server (${ownerDescription(databasePath) ?? "unknown"}) took it over`)
      return
    }
    if (inodeOf(ownershipPath(databasePath)) !== ownershipInode) {
      loseOwnership("its ownership lock file was removed or replaced")
    }
  }, options.checkIntervalMilliseconds ?? OWNERSHIP_CHECK_MS)
  check.unref()

  return {
    owner,
    release: async () => {
      if (released) return
      released = true
      clearInterval(check)
      try {
        if (field(readOwner(databasePath), "bootId") === owner.bootId) {
          rmSync(ownerPath(databasePath), { force: true })
        }
      } catch {}
      await unlockLegacy?.().catch(() => undefined)
      ownership.exec(ROLLBACK)
      ownership.close()
    }
  }
}
