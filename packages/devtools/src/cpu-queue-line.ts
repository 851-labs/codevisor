import { execFileSync } from "node:child_process"
import {
  closeSync,
  constants,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeSync
} from "node:fs"
import { join } from "node:path"

export interface Place {
  readonly isFirst: () => boolean
  readonly leave: () => void
}

export interface RunningBuild {
  readonly cores: number
  readonly startedAt: number
  readonly gigabytes?: number
  readonly work?: string
  readonly pid?: number
}

export interface Slot {
  readonly record: (build: RunningBuild, pid?: number) => void
  readonly empty: () => void
  readonly close: () => void
}

export interface Slots {
  readonly free: Slot | undefined
  readonly running: ReadonlyArray<RunningBuild>
}

interface Holder extends RunningBuild {
  readonly pidStarted?: string
}

const lockedOpen = 0x20
const openLocked = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | lockedOpen
let placesTaken = 0

export function joinLine(folder: string): Place {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  placesTaken += 1
  const name = [Date.now(), process.pid, placesTaken].join("-")
  const path = join(folder, name)
  const file = lock(path)
  if (file === undefined) return joinLine(folder)

  return {
    isFirst: () => {
      const ahead = readdirSync(folder)
        .filter((other) => isAhead(other, name))
        .filter((other) => isWaiting(join(folder, other)))
      return ahead.length === 0
    },
    leave: () => {
      rmSync(path, { force: true })
      closeSync(file)
    }
  }
}

export function hasWaiting(folder: string): boolean {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  return readdirSync(folder).some((name) => isWaiting(join(folder, name)))
}

export function lookAtSlots(folder: string, count: number): Slots {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const running: Array<RunningBuild> = []
  let free: Slot | undefined
  for (let index = 0; index < count; index += 1) {
    const path = join(folder, String(index))
    const file = lock(path)
    const holder = holderIn(path)
    if (file === undefined) running.push(holder ?? { cores: 0, startedAt: 0 })
    else if (holder !== undefined && outlivesItsQueue(holder)) {
      running.push(holder)
      closeSync(file)
    } else if (free === undefined) free = slotOf(file)
    else closeSync(file)
  }
  return { free, running }
}

function isAhead(other: string, own: string): boolean {
  const [theirs = 0, mine = 0] = [other, own].map((name) => Number(name.split("-")[0]))
  return theirs < mine || (theirs === mine && other < own)
}

function isWaiting(path: string): boolean {
  const file = lock(path)
  if (file === undefined) return true

  rmSync(path, { force: true })
  closeSync(file)
  return false
}

function slotOf(file: number): Slot {
  return {
    record: (build, pid) => {
      const pidStarted = pid === undefined ? undefined : startOf(pid)
      ftruncateSync(file)
      writeSync(file, JSON.stringify({ ...build, pid, pidStarted }), 0)
    },
    empty: () => ftruncateSync(file),
    close: () => closeSync(file)
  }
}

function lock(path: string): number | undefined {
  try {
    return openSync(path, openLocked, 0o600)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EAGAIN") return undefined
    throw error
  }
}

function holderIn(path: string): Holder | undefined {
  try {
    const known: unknown = JSON.parse(readFileSync(path, "utf8"))
    return isHolder(known) ? known : undefined
  } catch {
    return undefined
  }
}

function isHolder(value: unknown): value is Holder {
  return (
    value !== null &&
    typeof value === "object" &&
    "cores" in value &&
    typeof value.cores === "number" &&
    "startedAt" in value &&
    typeof value.startedAt === "number"
  )
}

function outlivesItsQueue({ pid, pidStarted }: Holder): boolean {
  return pid !== undefined && pidStarted !== undefined && startOf(pid) === pidStarted
}

function startOf(pid: number): string | undefined {
  try {
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: undefined }
    }).trim()
  } catch {
    return undefined
  }
}
