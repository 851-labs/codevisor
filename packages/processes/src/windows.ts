import { spawn } from "node:child_process"
import { Socket } from "node:net"
import { createInterface } from "node:readline"

import { windowsProcessHelper } from "./commands.ts"

export interface WindowsGpuCounters {
  readonly model?: string
  readonly engines: ReadonlyArray<{ readonly name: string; readonly percent: number }>
}

export const readWindowsProcesses = (includeCommand: boolean) =>
  processTable(includeCommand ? "commands" : "identities")

export const readWindowsGpu = (): Promise<WindowsGpuCounters> => gpuCounters("gpu")

const sampler = <T>() => {
  let connection: ReturnType<typeof openSampler<T>> | undefined
  return (query: string) => {
    connection ??= openSampler<T>(() => {
      connection = undefined
    })
    return connection(query)
  }
}

const openSampler = <T>(onClose: () => void) => {
  const child = spawn(windowsProcessHelper, [], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"]
  })
  child.unref()
  const pending: PromiseWithResolvers<T>[] = []
  let timer: NodeJS.Timeout | undefined
  let closed = false
  const close = (reason = new Error("The Windows system monitor stopped")) => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    child.stdin.end()
    onClose()
    for (const task of pending.splice(0)) task.reject(reason)
  }
  child.once("exit", () => close())
  child.once("error", close)
  child.stdin.once("error", close)
  child.stdout.once("error", close)
  const output = createInterface({ input: child.stdout })
  output.on("line", (line) => {
    const task = pending.shift()
    if (task === undefined) return
    try {
      task.resolve(JSON.parse(line))
    } catch {
      task.reject(new Error("Invalid Windows system monitor response"))
    }
    if (pending.length > 0) return
    clearTimeout(timer)
    timer = setTimeout(close, 8000)
    timer.unref()
    if (child.stdout instanceof Socket) child.stdout.unref()
    if (child.stdin instanceof Socket) child.stdin.unref()
  })
  return (query: string) => {
    if (pending.length === 0) {
      if (child.stdout instanceof Socket) child.stdout.ref()
      if (child.stdin instanceof Socket) child.stdin.ref()
      clearTimeout(timer)
      timer = setTimeout(() => {
        child.kill()
        close(new Error("Windows system monitor timed out"))
      }, 10_000)
    }
    const task = Promise.withResolvers<T>()
    pending.push(task)
    child.stdin.write(query + "\n")
    return task.promise
  }
}

const processTable = sampler<import("./index.mjs").ProcessTableEntry[]>()
const gpuCounters = sampler<WindowsGpuCounters>()
