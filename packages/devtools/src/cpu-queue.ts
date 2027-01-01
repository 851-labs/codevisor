import { spawn, type SpawnOptions } from "node:child_process"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve as resolvePath } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { joinLine, lookAtSlots, type RunningBuild, type Slot } from "./cpu-queue-line.ts"
import { type MacLoad, macLoad } from "./cpu-queue-load.ts"
import { runsSwift, swiftTemporaryFolder } from "./swift-temporary.ts"

export interface CpuQueue {
  readonly folder: string
  readonly load: (measuringMilliseconds: number) => Promise<MacLoad>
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

export const usualCores = 4
const fewestCores = 2
const shareOfTheMac = 0.8
const mostBuilds = 6
const buildsThatAlwaysRun = 2
const mostShortCommands = 6
const shortCommandsThatAlwaysRun = 2
const longBuildMilliseconds = 10 * 60_000
const warmUpMilliseconds = 10_000
const pollMilliseconds = 250
const buildMeasuringMilliseconds = 1000
const shortMeasuringMilliseconds = 100
const reminderMilliseconds = 30_000
const bloodPackageOfManyGigabytes = join("packages", "blood", "ui")
const lineOf: Readonly<Record<Pace, string>> = { short: "waiting-short", long: "waiting" }

export function machineQueue(): CpuQueue {
  return { folder: join(homedir(), ".codevisor-development", "cpu-queue"), load: macLoad }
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
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
      ...grant.environment
    }
    if (runsSwift(command, args)) env.TMPDIR = swiftTemporaryFolder(env.TMPDIR)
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
  return finished(command, args, { stdio: "inherit", shell, ...options }, grantOf(1))
}

export async function queueThisScript(request: CoreRequest = {}): Promise<void> {
  const environment = request.environment ?? process.env
  if (coresOfParent(environment) !== undefined || isUnqueued(environment)) return

  process.exit(await runHeavy(process.execPath, process.argv.slice(1), request))
}

export function paceOf(command: string, args: ReadonlyArray<string>): Pace {
  const tool = basename(command).replace(/\.exe$/, "")
  if (tool === "bunx" || tool === "npx") return paceOf(args[0] ?? "", args.slice(1))
  if (tool === "tsc" || tool === "tsgo") return "short"
  if (tool === "blood") return bloodPace(args)
  if (tool === "vitest") return args.some(isTestFile) ? "short" : "long"

  const checksOnePackage =
    tool === "turbo" &&
    args.includes("typecheck") &&
    args.some((word) => /^(?:--filter|-F)(?:=|$)/.test(word))
  return checksOnePackage ? "short" : "long"
}

export function bloodPace(words: ReadonlyArray<string>): Pace {
  const [command, ...rest] = words.filter((word) => word !== "--frozen")
  const isShort =
    command === "check" || command === "lint" || (command === "test" && isSmallTest(rest))
  return isShort ? "short" : "long"
}

const isSmallTest = (words: ReadonlyArray<string>): boolean =>
  words.length > 0 && !words.some((word) => resolvePath(word).endsWith(bloodPackageOfManyGigabytes))

const isTestFile = (word: string): boolean => /\.test\.[cm]?[jt]sx?$/.test(word)

export async function takeCores({
  wanted = usualCores,
  pace = "long",
  environment = process.env,
  queue = machineQueue(),
  say = console.error
}: CoreRequest = {}): Promise<CoreGrant> {
  const inherited = coresOfParent(environment)
  if (inherited !== undefined) return grantOf(Math.min(inherited, wanted))
  if (isUnqueued(environment)) return grantOf(wanted)
  const start = pace === "short" ? startShortCommand : startBuild
  return waitForTurn(join(queue.folder, lineOf[pace]), () => start(queue, wanted), say)
}

async function waitForTurn(
  line: string,
  start: () => Promise<CoreGrant | undefined>,
  say: (message: string) => void
): Promise<CoreGrant> {
  const place = joinLine(line)
  const reminder = remindWhileWaiting(say)
  try {
    for (;;) {
      if (place.isFirst()) {
        const grant = await start()
        if (grant !== undefined) return grant
      }
      reminder()
      await sleep(pollMilliseconds)
    }
  } finally {
    place.leave()
  }
}

async function startShortCommand(queue: CpuQueue, wanted: number): Promise<CoreGrant | undefined> {
  const { free, running } = lookAtSlots(join(queue.folder, "running-short"), mostShortCommands)
  if (free === undefined) return undefined

  const load = await queue.load(shortMeasuringMilliseconds)
  if (running.length >= mostShortCommandsOn(load)) {
    free.close()
    return undefined
  }
  return buildIn(free, Math.min(wanted, Math.max(fewestCores, quietCores(load, []))))
}

const mostShortCommandsOn = ({ usable, isShortOfMemory }: MacLoad): number =>
  isShortOfMemory
    ? shortCommandsThatAlwaysRun
    : Math.max(shortCommandsThatAlwaysRun, Math.floor(usable / fewestCores))

async function startBuild(queue: CpuQueue, wanted: number): Promise<CoreGrant | undefined> {
  const { free, running } = lookAtSlots(join(queue.folder, "running"), mostBuilds)
  if (free === undefined) return undefined

  const load = await queue.load(buildMeasuringMilliseconds)
  if (load.isTooHot || running.length >= mostBuildsOn(load)) {
    free.close()
    return undefined
  }

  const quiet = quietCores(load, running)
  const least = Math.min(fewestCores, wanted)
  const alwaysRun = load.isShortOfMemory ? 1 : buildsThatAlwaysRun
  const recent = running.filter(({ startedAt }) => Date.now() - startedAt < longBuildMilliseconds)
  const counted = load.isShortOfMemory ? running : recent
  if (counted.length < alwaysRun) return buildIn(free, Math.min(wanted, Math.max(least, quiet)))
  if (!load.isShortOfMemory && quiet >= least) return buildIn(free, Math.min(wanted, quiet))

  free.close()
  return undefined
}

const mostBuildsOn = ({ usable }: MacLoad): number =>
  Math.max(buildsThatAlwaysRun, Math.floor(usable / fewestCores))

function quietCores({ usable, busy }: MacLoad, running: ReadonlyArray<RunningBuild>): number {
  const warmingUp = running
    .filter(({ startedAt }) => Date.now() - startedAt < warmUpMilliseconds)
    .reduce((sum, { cores }) => sum + cores, 0)
  return Math.floor(usable * shareOfTheMac - busy - warmingUp)
}

function buildIn(slot: Slot, cores: number): CoreGrant {
  const build = { cores, startedAt: Date.now() }
  slot.record(build)
  let isReleased = false
  return {
    ...grantOf(cores),
    usedBy: (pid) => slot.record(build, pid),
    release: () => {
      if (isReleased) return
      isReleased = true
      slot.empty()
      slot.close()
    }
  }
}

function grantOf(cores: number): CoreGrant {
  return {
    cores,
    environment: limitsFor(cores),
    usedBy: () => undefined,
    release: () => undefined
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
