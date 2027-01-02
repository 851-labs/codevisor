import { stat } from "node:fs/promises"

import { runningProcesses, withDescendants, type RunningProcess } from "./process-usage.js"

export interface BackgroundCommand {
  readonly id: string
  readonly startedAt: number
  readonly lastTurnAt: number
  readonly process: CommandProcess
}

export type CommandProcess =
  | { readonly kind: "spawned"; readonly pid: number | undefined; readonly outputPath: string }
  | { readonly kind: "listed" }
  | { readonly kind: "agent" }
  | { readonly kind: "startedBy"; readonly program: string }

export const listedCommand = (
  task: { readonly id: string; readonly taskType: string; readonly startedAt?: string | undefined },
  lastTurnAt: number
): BackgroundCommand => {
  const startedAt = task.startedAt === undefined ? lastTurnAt : Date.parse(task.startedAt)
  return {
    id: task.id,
    startedAt,
    lastTurnAt: Math.max(startedAt, lastTurnAt),
    process: { kind: task.taskType === "subagent" ? "agent" : "listed" }
  }
}

export const programCommand = (program: string, lastTurnAt: number): BackgroundCommand => ({
  id: `started-by-${program}`,
  startedAt: lastTurnAt,
  lastTurnAt,
  process: { kind: "startedBy", program }
})

export interface BackgroundWork {
  readonly lastWorkedAt: (commands: ReadonlyArray<BackgroundCommand>) => Promise<number | undefined>
}

export interface BackgroundWorkOptions {
  readonly now?: () => number
  readonly processes?: () => Promise<ReadonlyArray<RunningProcess>>
  readonly writtenAt?: (path: string | undefined) => Promise<number>
}

interface Observation {
  readonly cpuSeconds: number
  readonly measuredAt: number
  readonly workedAt: number
}

const minuteMs = 60_000
const pauseMs = 30 * minuteMs
export const LONGEST_BACKGROUND_WORK_MS = 12 * 60 * minuteMs
const workingShareOfCore = 0.03
const shortestMeasureMs = minuteMs / 2

export const makeBackgroundWork = (options: BackgroundWorkOptions = {}): BackgroundWork => {
  const now = options.now ?? Date.now
  const processes = options.processes ?? (() => runningProcesses())
  const writtenAt = options.writtenAt ?? modifiedAt
  let observed = new Map<string, Observation>()

  const observe = async (
    command: BackgroundCommand,
    table: ReadonlyArray<RunningProcess>
  ): Promise<Observation> => {
    const measuredAt = now()
    if (command.process.kind === "agent") return { cpuSeconds: 0, measuredAt, workedAt: measuredAt }

    const { roots, outputPath } = rootsOf(command, table)
    if (command.process.kind === "startedBy" && roots.length === 0)
      return { cpuSeconds: 0, measuredAt, workedAt: 0 }
    const cpuSeconds = withDescendants(table, roots).reduce((sum, one) => sum + one.cpuSeconds, 0)
    const output = await writtenAt(outputPath)
    const earlier = observed.get(command.id)
    if (earlier === undefined)
      return { cpuSeconds, measuredAt, workedAt: Math.max(command.startedAt, output) }

    const workedAt = Math.max(earlier.workedAt, output)
    const elapsedMs = measuredAt - earlier.measuredAt
    if (elapsedMs < shortestMeasureMs) return { ...earlier, workedAt }

    const share = ((cpuSeconds - earlier.cpuSeconds) * 1000) / elapsedMs
    return {
      cpuSeconds,
      measuredAt,
      workedAt: share >= workingShareOfCore ? measuredAt : workedAt
    }
  }

  return {
    lastWorkedAt: async (commands) => {
      if (commands.length === 0) {
        observed = new Map()
        return undefined
      }
      const table = await processes()
      const next = new Map<string, Observation>()
      for (const command of commands) next.set(command.id, await observe(command, table))
      observed = next
      const worked = Math.max(
        ...commands.map((command) =>
          Math.min(
            next.get(command.id)!.workedAt,
            command.lastTurnAt + LONGEST_BACKGROUND_WORK_MS - pauseMs
          )
        )
      )
      return worked === 0 ? undefined : worked
    }
  }
}

const rootsOf = (
  { id, process }: BackgroundCommand,
  table: ReadonlyArray<RunningProcess>
): { readonly roots: ReadonlyArray<number>; readonly outputPath: string | undefined } => {
  if (process.kind === "spawned")
    return {
      roots: process.pid === undefined ? [] : [process.pid],
      outputPath: process.outputPath
    }
  if (process.kind === "startedBy") {
    const parents = new Set(
      table.filter(({ name }) => name === process.program).map(({ pid }) => pid)
    )
    const started = table.filter(
      ({ parent, name }) => parents.has(parent) && name !== process.program
    )
    return { roots: started.map(({ pid }) => pid), outputPath: undefined }
  }
  const isItsOutput = (path: string) => path.endsWith(`/${id}.output`)
  const writers = table.filter(({ writesTo }) => writesTo.some(isItsOutput))
  return {
    roots: writers.map(({ pid }) => pid),
    outputPath: writers[0]?.writesTo.find(isItsOutput)
  }
}

const modifiedAt = async (path: string | undefined): Promise<number> => {
  if (path === undefined) return 0
  const found = await stat(path).catch(() => undefined)
  return found === undefined ? 0 : found.mtimeMs
}
