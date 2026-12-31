import { execFileSync } from "node:child_process"
import { availableParallelism, cpus } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"

export interface MacLoad {
  readonly usable: number
  readonly busy: number
  readonly isShortOfMemory: boolean
}

const settings = ["kern.sched_recommended_cores", "kern.memorystatus_vm_pressure_level"]
const memoryWarning = 2

export async function macLoad(measuringMilliseconds: number): Promise<MacLoad> {
  const [recommended = "", pressure = ""] = execFileSync("/usr/sbin/sysctl", ["-n", ...settings], {
    encoding: "utf8"
  }).split("\n")
  const busy = await busyCores(measuringMilliseconds)
  return {
    usable: coresIn(recommended) || availableParallelism(),
    busy,
    isShortOfMemory: Number(pressure) >= memoryWarning
  }
}

export function coresIn(recommended: string): number {
  if (!/^\d+$/.test(recommended)) return 0
  return BigInt(recommended).toString(2).replaceAll("0", "").length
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
