import { execFileSync, spawn, type SpawnOptions } from "node:child_process"
import {
  closeSync,
  constants,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync
} from "node:fs"
import { availableParallelism, cpus, homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

export interface CpuQueue {
  readonly folder: string
  readonly cores: number
  readonly keptForShort: number
  readonly busyCores: () => Promise<number>
}

export type Pace = "short" | "long"

export interface CoreRequest {
  readonly wanted?: number
  readonly pace?: Pace
  readonly environment?: Environment
  readonly queue?: CpuQueue
  readonly say?: (message: string) => void
}

export interface CoreGrant {
  readonly cores: number
  readonly environment: Readonly<Record<string, string>>
  readonly usedBy: (pid: number) => void
  readonly release: () => void
}

export interface HeavyOptions extends CoreRequest {
  readonly spawn?: SpawnOptions
}

type Environment = Readonly<Record<string, string | undefined>>
type Core = { readonly file: number }

interface Lane {
  readonly turn: string
  readonly cores: ReadonlyArray<string>
  readonly others: ReadonlyArray<string>
  readonly room: (held: number) => Promise<number>
}

export const usualCores = 4
const fewestCores = 2
const shareOfTheMac = 0.8
const coresKeptForShort = 3
const pollMilliseconds = 250
const measuringMilliseconds = 1000
const reminderMilliseconds = 30_000
const lockedOpen = 0x20
const openLocked = constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | lockedOpen

export function machineQueue(): CpuQueue {
  return {
    folder: join(homedir(), ".codevisor-development", "cpu-queue"),
    cores: Math.max(1, Math.floor(availableParallelism() * shareOfTheMac)),
    keptForShort: coresKeptForShort,
    busyCores
  }
}

export async function runHeavy(
  command: string,
  args: ReadonlyArray<string>,
  { spawn: options = {}, ...request }: HeavyOptions = {}
): Promise<number> {
  const environment = request.environment ?? { ...process.env, ...options.env }
  if (isUnqueued(environment)) return runNow(command, args, options)

  const grant = await takeCores({ ...request, environment })
  try {
    const words = ["-n", "10", command, ...args]
    const env = { ...process.env, ...options.env, ...grant.environment }
    return await finished("/usr/bin/nice", words, { stdio: "inherit", ...options, env }, grant)
  } finally {
    grant.release()
  }
}

const runNow = (
  command: string,
  args: ReadonlyArray<string>,
  options: SpawnOptions
): Promise<number> => {
  const shell = process.platform === "win32" && !isAbsolute(command)
  return finished(command, args, { stdio: "inherit", shell, ...options }, grantOf(1, []))
}

export async function queueThisScript(request: CoreRequest = {}): Promise<void> {
  const environment = request.environment ?? process.env
  if (coresOfParent(environment) !== undefined || isUnqueued(environment)) return

  process.exit(await runHeavy(process.execPath, process.argv.slice(1), request))
}

export function bloodPace(words: ReadonlyArray<string>): Pace {
  const [command, ...rest] = words.filter((word) => word !== "--frozen")
  const isShort =
    command === "check" || command === "lint" || (command === "test" && rest.length > 0)
  return isShort ? "short" : "long"
}

export async function takeCores({
  wanted = usualCores,
  pace = "long",
  environment = process.env,
  queue = machineQueue(),
  say = console.error
}: CoreRequest = {}): Promise<CoreGrant> {
  const inherited = coresOfParent(environment)
  if (inherited !== undefined) return grantOf(Math.min(inherited, wanted), [])
  if (isUnqueued(environment)) return grantOf(wanted, [])

  mkdirSync(queue.folder, { recursive: true, mode: 0o700 })
  const lane = laneFor(pace, queue)
  const reminder = remindWhileWaiting(say)
  const turn = await untilTaken(() => lock(lane.turn), reminder)
  try {
    const taken = await untilTaken(() => takeFrom(lane, wanted), reminder)
    return grantOf(taken.length, taken)
  } finally {
    closeSync(turn.file)
  }
}

function laneFor(pace: Pace, queue: CpuQueue): Lane {
  const cores = Array.from({ length: queue.cores }, (_, index) =>
    join(queue.folder, `core-${index}`)
  )
  const turn = join(queue.folder, `turn-${pace}`)
  if (pace === "short") {
    return { turn, cores: cores.toReversed(), others: [], room: async () => queue.cores }
  }

  const open = Math.max(1, queue.cores - queue.keptForShort)
  return {
    turn,
    cores: cores.slice(0, open),
    others: cores.slice(open),
    room: async (held) => {
      const quiet = queue.cores - (await queue.busyCores())
      if (held === 0) return Math.max(fewestCores, quiet)
      return Math.min(open - held, quiet)
    }
  }
}

async function takeFrom(lane: Lane, wanted: number): Promise<ReadonlyArray<Core> | undefined> {
  const free = lane.cores.map(freeCore).filter((core) => core !== undefined)
  const held = lane.cores.length - free.length + lane.others.filter(isHeld).length
  const most = Math.min(wanted, lane.cores.length)
  const least = Math.min(fewestCores, most)
  const allowed = Math.floor(Math.min(most, free.length, await lane.room(held)))
  const taken = free.slice(0, allowed < least ? 0 : allowed)
  for (const core of free.slice(taken.length)) closeSync(core.file)
  return taken.length === 0 ? undefined : taken
}

function isHeld(path: string): boolean {
  const core = freeCore(path)
  if (core !== undefined) closeSync(core.file)
  return core === undefined
}

async function busyCores(): Promise<number> {
  const before = coreTimes()
  await sleep(measuringMilliseconds)
  const after = coreTimes()
  const spent = after.all - before.all
  return spent === 0 ? 0 : (1 - (after.idle - before.idle) / spent) * availableParallelism()
}

function coreTimes(): { readonly idle: number; readonly all: number } {
  const times = cpus().map((cpu) => cpu.times)
  const idle = times.reduce((sum, time) => sum + time.idle, 0)
  const all = times.reduce((sum, { user, nice, sys, irq }) => sum + user + nice + sys + irq, idle)
  return { idle, all }
}

async function untilTaken<Taken>(
  take: () => Taken | undefined | Promise<Taken | undefined>,
  reminder: () => void
): Promise<Taken> {
  for (;;) {
    const taken = await take()
    if (taken !== undefined) return taken

    reminder()
    await sleep(pollMilliseconds)
  }
}

function lock(path: string): Core | undefined {
  try {
    return { file: openSync(path, openLocked, 0o600) }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EAGAIN") return undefined
    throw error
  }
}

function freeCore(path: string): Core | undefined {
  const core = lock(path)
  if (core === undefined) return undefined

  const user = readFileSync(path, "utf8")
  if (user === "") return core
  if (outlivesItsHolder(user)) {
    closeSync(core.file)
    return undefined
  }
  ftruncateSync(core.file)
  return core
}

function outlivesItsHolder(user: string): boolean {
  const [pid = "", ...started] = user.split(" ")
  return started.join(" ") === startOf(Number(pid))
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

function grantOf(cores: number, held: ReadonlyArray<Core>): CoreGrant {
  let isReleased = false
  return {
    cores,
    environment: limitsFor(cores),
    usedBy: (pid) => {
      const started = held.length > 0 ? startOf(pid) : undefined
      if (started === undefined) return
      for (const { file } of held) writeSync(file, `${pid} ${started}`, 0)
    },
    release: () => {
      if (isReleased) return
      isReleased = true
      for (const { file } of held) {
        ftruncateSync(file)
        closeSync(file)
      }
    }
  }
}

function limitsFor(cores: number): Readonly<Record<string, string>> {
  const count = String(cores)
  return {
    CODEVISOR_BUILD_CORES: count,
    CODEVISOR_BUILD_SLOT: "1",
    BLOOD_JOBS: count,
    CARGO_BUILD_JOBS: count,
    GOMAXPROCS: count,
    RAYON_NUM_THREADS: count,
    TURBO_CONCURRENCY: count,
    VITEST_MAX_WORKERS: count
  }
}

function coresOfParent(environment: Environment): number | undefined {
  const cores = Number(environment.CODEVISOR_BUILD_CORES)
  if (cores > 0) return cores
  return environment.CODEVISOR_BUILD_SLOT === undefined ? undefined : usualCores
}

const isUnqueued = (environment: Environment): boolean =>
  process.platform !== "darwin" || Boolean(environment.CI)

function remindWhileWaiting(say: (message: string) => void): () => void {
  const started = Date.now()
  let next = started
  return () => {
    const now = Date.now()
    if (now < next) return
    next = now + reminderMilliseconds
    const waited = Math.round((now - started) / 1000)
    say(`This Mac is busy with other builds; waiting for a turn (${waited}s)`)
  }
}

function finished(
  command: string,
  args: ReadonlyArray<string>,
  options: SpawnOptions,
  grant: CoreGrant
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options)
    if (child.pid !== undefined) grant.usedBy(child.pid)
    const pass = (signal: NodeJS.Signals) => child.kill(signal)
    const signals: ReadonlyArray<NodeJS.Signals> = ["SIGINT", "SIGTERM", "SIGHUP"]
    for (const signal of signals) process.on(signal, pass)
    const settle = () => {
      for (const signal of signals) process.off(signal, pass)
    }
    child.once("error", (error) => {
      settle()
      reject(error)
    })
    child.once("close", (code) => {
      settle()
      resolve(code ?? 1)
    })
  })
}
