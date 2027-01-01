import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)

export const UNUSED_AFTER_MS = 4 * 60 * 60_000
const lookEveryMs = 60 * 60_000
const foldersLookedInto = 5
const leavingPrefix = "build.unused-"
const outputBytes = 64 * 1024 * 1024
const bloodOutputs = [
  "client",
  "client.exe",
  "libCodevisorMacHost.dylib",
  "libscreen_channel.dylib",
  "libscreen_channel.so",
  "mac-host-objects",
  "test-stores",
  "tools",
  "without-tests",
  "without-tests.txt"
]

interface UnusedBuilds {
  readonly worktrees: ReadonlyArray<string>
  readonly commands: ReadonlyArray<string>
  readonly now?: number
}

export async function removeUnusedBuilds({
  worktrees,
  commands,
  now = Date.now()
}: UnusedBuilds): Promise<Array<string>> {
  const removed: Array<string> = []
  for (const root of worktrees) {
    if (isInUse(root, commands)) continue

    await removeLeftovers(join(root, "tmp"))
    const app = join(root, "tmp", "build")
    if (isUnused(await lastUse(app, foldersLookedInto), now)) {
      await removeWhole(app)
      removed.push(app)
    }
    const outputs = bloodOutputs.map((name) => join(root, "build", name))
    const uses = await Promise.all(outputs.map((path) => lastUse(path, 1)))
    if (isUnused(Math.max(...uses), now)) {
      for (const path of outputs) await rm(path, { recursive: true, force: true })
      removed.push(join(root, "build"))
    }
  }
  return removed
}

export async function markBuildUsed(repoRoot: string, now = new Date()): Promise<void> {
  await utimes(join(repoRoot, "tmp", "build"), now, now).catch(() => {})
}

export async function isTimeToLook(stamp: string, now = Date.now()): Promise<boolean> {
  const last = await stat(stamp).catch(() => undefined)
  if (last !== undefined && now - last.mtimeMs < lookEveryMs) return false

  await mkdir(dirname(stamp), { recursive: true })
  await writeFile(stamp, "")
  return true
}

export async function worktreesOf(repoRoot: string): Promise<Array<string>> {
  const words = ["-C", repoRoot, "worktree", "list", "--porcelain", "-z"]
  const { stdout } = await exec("git", words)
  return stdout
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
}

export async function runningCommands(): Promise<Array<string>> {
  const { stdout } = await exec("ps", ["-axww", "-o", "command="], { maxBuffer: outputBytes })
  return stdout.split("\n")
}

const isUnused = (lastUsed: number, now: number): boolean =>
  lastUsed > 0 && now - lastUsed >= UNUSED_AFTER_MS

function isInUse(root: string, commands: ReadonlyArray<string>): boolean {
  const places = ["tmp/build/", "scripts/", "packages/"].map((place) => join(root, place))
  return commands.some((command) => places.some((place) => command.includes(place)))
}

async function lastUse(path: string, depth: number): Promise<number> {
  const info = await stat(path).catch(() => undefined)
  if (info === undefined) return 0
  if (!info.isDirectory() || depth === 0) return info.mtimeMs

  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  const folders = entries.filter((entry) => entry.isDirectory())
  const uses = await Promise.all(folders.map(({ name }) => lastUse(join(path, name), depth - 1)))
  return uses.reduce((latest, use) => Math.max(latest, use), info.mtimeMs)
}

async function removeWhole(path: string): Promise<void> {
  const leaving = join(dirname(path), `${leavingPrefix}${randomUUID()}`)
  await rename(path, leaving)
  await rm(leaving, { recursive: true, force: true })
}

async function removeLeftovers(folder: string): Promise<void> {
  const names = await readdir(folder).catch(() => [])
  for (const name of names.filter((entry) => entry.startsWith(leavingPrefix)))
    await rm(join(folder, name), { recursive: true, force: true })
}
