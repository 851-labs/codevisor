import { execFileSync } from "node:child_process"
import { availableParallelism, cpus, homedir, totalmem } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

export interface MacLoad {
  readonly usable: number
  readonly busy: number
  readonly isShortOfMemory: boolean
  readonly freeGigabytes: number
  readonly isTooHot: boolean
}

const settings = [
  "kern.sched_recommended_cores",
  "kern.memorystatus_vm_pressure_level",
  "kern.memorystatus_level"
]
const memoryWarning = 2
const percentToKeepFree = 30
const bytesPerGigabyte = 1024 ** 3
const sensors = join(homedir(), ".codevisor-development", "bin", "mac-sensors")
const chipSensor = "TPDX"
const hottestDegrees = 85

export async function macLoad(measuringMilliseconds: number): Promise<MacLoad> {
  const [recommended = "", pressure = "", freePercent = ""] = execFileSync(
    "/usr/sbin/sysctl",
    ["-n", ...settings],
    { encoding: "utf8" }
  ).split("\n")
  const busy = await busyCores(measuringMilliseconds)
  return {
    usable: coresIn(recommended) || availableParallelism(),
    busy,
    isShortOfMemory: Number(pressure) >= memoryWarning,
    freeGigabytes: freeGigabytesAt(Number(freePercent), totalmem()),
    isTooHot: chipDegreesIn(readSensors()) > hottestDegrees
  }
}

export const freeGigabytesAt = (freePercent: number, totalBytes: number): number =>
  ((freePercent - percentToKeepFree) / 100) * (totalBytes / bytesPerGigabyte)

export function gigabytesByFamily(pids: ReadonlyArray<number>): ReadonlyArray<number> {
  return gigabytesIn(
    execFileSync("/bin/ps", ["-Ao", "pid=,ppid=,rss="], { encoding: "utf8" }),
    pids
  )
}

export function gigabytesIn(processes: string, pids: ReadonlyArray<number>): ReadonlyArray<number> {
  const rows = processes
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .map(([pid = 0, parent = 0, kilobytes = 0]) => ({ pid, parent, kilobytes }))
  const children = new Map<number, number[]>()
  for (const { pid, parent } of rows) {
    children.set(parent, [...(children.get(parent) ?? []), pid])
  }
  const sizes = new Map(rows.map(({ pid, kilobytes }) => [pid, kilobytes]))
  return pids.map((pid) => {
    const family = [pid]
    for (const member of family) family.push(...(children.get(member) ?? []))
    return family.reduce((sum, member) => sum + (sizes.get(member) ?? 0), 0) / 1024 ** 2
  })
}

export function coresIn(recommended: string): number {
  if (!/^\d+$/.test(recommended)) return 0
  return BigInt(recommended).toString(2).replaceAll("0", "").length
}

export function chipDegreesIn(readings: string): number {
  const chip = readings.split("\n").find((line) => line.startsWith(chipSensor))
  return Number(chip?.trim().split(/\s+/).at(-1) ?? 0)
}

function readSensors(): string {
  try {
    return execFileSync(sensors, [chipSensor], { encoding: "utf8" })
  } catch {
    return ""
  }
}

async function busyCores(measuringMilliseconds: number): Promise<number> {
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
