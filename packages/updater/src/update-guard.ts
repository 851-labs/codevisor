import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"

import { jsonField } from "./json-fields.js"
import { stagedRuntime, type RestartPlan } from "./self-update.js"

const LONGEST_COPY_MS = 600_000

export interface GuardedUpdate {
  readonly pointer?: {
    readonly path: string
    readonly versions: string
    readonly installed: string
    readonly staged: string
    readonly launcher: string
  }
  readonly guard: string
  readonly installRoot: string
  readonly dataDir: string
  readonly databasePath: string
  readonly oldBuild: number
  readonly newBuild: number
  readonly restart: RestartPlan
  readonly serveArgs: ReadonlyArray<string>
}

export type GuardedOutcome =
  | { readonly kind: "cameBack"; readonly build: number; readonly at: string }
  | { readonly kind: "wentBack"; readonly build: number; readonly at: string }
  | { readonly kind: "neverInstalled"; readonly build: number; readonly at: string }

export const guardIn = (runtime: string): string | undefined => {
  const program = join(runtime, "libexec", "codevisor-update")
  return existsSync(program) ? program : undefined
}

export const handToGuard = async (update: GuardedUpdate): Promise<void> => {
  const plan = join(guardFolder(update.dataDir), "plan.json")
  mkdirSync(guardFolder(update.dataDir), { recursive: true, mode: 0o700 })
  writeFileSync(plan, JSON.stringify(planFor(update)), { mode: 0o600 })
  try {
    await promisify(execFile)(update.guard, ["prepare", plan, recordPath(update.dataDir)], {
      windowsHide: true,
      timeout: LONGEST_COPY_MS
    })
  } catch (cause) {
    throw new Error(
      `Codevisor could not keep a copy of this version, so it did not update. ${reasonOf(cause)}`,
      { cause }
    )
  }
}

export const readGuardedOutcome = (dataDir: string): GuardedOutcome | undefined => {
  const record = readRecord(recordPath(dataDir))
  const build = jsonField(record, "new_build")
  const since = jsonField(record, "since_ms")
  if (typeof build !== "number" || typeof since !== "number") return undefined
  const kind = outcomeOf(jsonField(record, "state"))
  return kind === undefined ? undefined : { kind, build, at: new Date(since).toISOString() }
}

const guardFolder = (dataDir: string): string => join(dataDir, "update")

const recordPath = (dataDir: string): string => join(guardFolder(dataDir), "update.json")

const planFor = (update: GuardedUpdate) => ({
  old_build: update.oldBuild,
  new_build: update.newBuild,
  ...locationFor(update),
  databases: [
    {
      path: update.databasePath,
      copy: join(guardFolder(update.dataDir), "codevisor-server.sqlite"),
      existed: false
    }
  ],
  report: join(guardFolder(update.dataDir), "first-launch.json"),
  runs: runsFor(update),
  old_process: process.pid,
  state: "waiting_for_exit",
  begun_ms: 0,
  since_ms: 0
})

const locationFor = ({ pointer, installRoot }: GuardedUpdate) => {
  if (pointer) {
    const { path, versions, installed, staged } = pointer
    return { place: { pointer: { path, versions, installed } }, staged, kept: installRoot }
  }
  return {
    place: { folder: { path: installRoot } },
    staged: stagedRuntime(installRoot),
    kept: installRoot + ".previous"
  }
}

const runsFor = ({ installRoot, restart, serveArgs, pointer }: GuardedUpdate) => {
  if (pointer)
    return {
      program: {
        path: "runtime/node/node.exe",
        args: [pointer.launcher, "main", "serve", ...serveArgs]
      }
    }
  return restart.kind === "systemd"
    ? { unit: { name: restart.unit, is_system: !restart.userManager } }
    : {
        program: {
          path: "bin/node",
          args: [join(installRoot, "main.js"), "serve", ...serveArgs]
        }
      }
}

const readRecord = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return undefined
  }
}

const outcomeOf = (state: unknown): GuardedOutcome["kind"] | undefined => {
  const restored = jsonField(state, "restored")
  if (jsonField(restored, "why") === "asked") return "wentBack"
  if (restored !== undefined) return "cameBack"
  if (jsonField(state, "restore_failed") !== undefined) return "cameBack"
  return jsonField(state, "not_installed") === undefined ? undefined : "neverInstalled"
}

const reasonOf = (cause: unknown): string => {
  const said = jsonField(cause, "stderr")
  if (typeof said === "string" && said.trim().length > 0) return said.trim()
  return cause instanceof Error ? cause.message : String(cause)
}
