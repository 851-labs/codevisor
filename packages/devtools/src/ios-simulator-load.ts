import { execFileSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"

export type CpuSeconds = ReadonlyMap<string, number>

export interface SettlingOptions {
  readonly measure: () => CpuSeconds
  readonly signal: AbortSignal
  readonly pauseMilliseconds?: number
  readonly longestMilliseconds?: number
}

const quietBelowCores = 1
const quietMeasurementsNeeded = 2

export async function simulatorSettled({
  measure,
  signal,
  pauseMilliseconds = 5000,
  longestMilliseconds = 3 * 60_000
}: SettlingOptions): Promise<void> {
  const started = performance.now()
  let before = { at: started, used: measure() }
  let quietMeasurements = 0
  while (quietMeasurements < quietMeasurementsNeeded && !signal.aborted) {
    if (performance.now() - started >= longestMilliseconds) return

    await sleep(pauseMilliseconds, undefined, { signal }).catch(() => undefined)
    const after = { at: performance.now(), used: measure() }
    const cores = secondsBetween(before.used, after.used) / ((after.at - before.at) / 1000)
    quietMeasurements = cores < quietBelowCores ? quietMeasurements + 1 : 0
    before = after
  }
}

export const cpuSecondsOfSimulator = (udid: string): CpuSeconds =>
  cpuSecondsIn(
    execFileSync("/bin/ps", ["-Ao", "pid=,ppid=,time=,command="], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    }),
    udid
  )

export function cpuSecondsIn(processes: string, udid: string): CpuSeconds {
  const rows = processes.split("\n").map((line) => {
    const [pid = "", parent = "", time = "", ...command] = line.trim().split(/\s+/)
    return { pid, parent, seconds: secondsOf(time), command: command.join(" ") }
  })
  const root = rows.find(({ command }) => command.includes("launchd_sim") && command.includes(udid))
  const children = rows.filter(({ parent }) => parent === root?.pid)
  return new Map(children.map(({ pid, seconds }) => [pid, seconds]))
}

const secondsBetween = (before: CpuSeconds, after: CpuSeconds): number =>
  [...after].reduce((sum, [pid, seconds]) => sum + seconds - (before.get(pid) ?? 0), 0)

const secondsOf = (time: string): number =>
  time.split(/[-:]/).reduce((sum, part) => sum * 60 + Number(part), 0)
