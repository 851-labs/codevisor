import type { ChildProcess } from "node:child_process"
import { createServer, connect, type Server, type Socket } from "node:net"

import { delay } from "./child-processes.ts"

const startupMs = 120_000
const retryMs = 100
const defaultIdleMs = 10 * 60_000

export interface OnDemandPort {
  readonly isRunning: () => boolean
  readonly stop: () => void
}

interface OnDemandOptions {
  readonly port: number
  readonly hosts: ReadonlyArray<string>
  readonly start: (port: number) => ChildProcess
  readonly idleMs?: number
}

interface Program {
  child?: ChildProcess
  readonly port: Promise<number>
}

export async function openOnDemandPort({
  port,
  hosts,
  start,
  idleMs = defaultIdleMs
}: OnDemandOptions): Promise<OnDemandPort> {
  let program: Program | undefined
  let idle: NodeJS.Timeout | undefined
  const callers = new Set<Socket>()

  let isStopped = false
  const begin = (): Program => {
    const forget = () => {
      if (program === started) program = undefined
    }
    const run = async () => {
      const inner = await freePort()
      if (isStopped) throw new Error("The port was closed")

      const child = start(inner)
      started.child = child
      child.once("exit", forget)
      child.once("error", forget)
      await waitUntilOpen(inner, child)
      return inner
    }
    const started: Program = { port: run() }
    started.port.catch(() => {
      forget()
      started.child?.kill("SIGTERM")
    })
    return started
  }
  const launch = (): Promise<number> => {
    program ??= begin()
    return program.port
  }
  const leave = (caller: Socket) => {
    callers.delete(caller)
    if (callers.size > 0) return

    clearTimeout(idle)
    idle = setTimeout(() => program?.child?.kill("SIGTERM"), idleMs)
    idle.unref()
  }
  const answer = (caller: Socket) => {
    clearTimeout(idle)
    callers.add(caller)
    caller.once("close", () => leave(caller))
    caller.on("error", () => caller.destroy())
    launch().then(
      (inner) => join(caller, inner),
      () => caller.destroy()
    )
  }

  const servers = await Promise.all(hosts.map((host) => listen(port, host, answer)))
  return {
    isRunning: () => program !== undefined,
    stop: () => {
      isStopped = true
      clearTimeout(idle)
      for (const server of servers) server.close()
      for (const caller of callers) caller.destroy()
      program?.child?.kill("SIGTERM")
    }
  }
}

function join(caller: Socket, port: number): void {
  if (caller.destroyed) return

  const inner = connect({ port, host: "localhost", autoSelectFamily: true })
  inner.on("error", () => caller.destroy())
  caller.once("close", () => inner.destroy())
  inner.once("close", () => caller.destroy())
  caller.pipe(inner).pipe(caller)
}

async function waitUntilOpen(port: number, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + startupMs
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) break
    if (await isOpen(port)) return

    await delay(retryMs)
  }
  throw new Error(`Nothing answered on port ${port}`)
}

function isOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect({ port, host: "localhost", autoSelectFamily: true })
    probe.once("connect", () => {
      probe.destroy()
      resolve(true)
    })
    probe.once("error", () => resolve(false))
  })
}

async function freePort(): Promise<number> {
  const server = await listen(0, "127.0.0.1", () => {})
  const address = server.address()
  await new Promise((resolve) => server.close(resolve))
  if (address === null || typeof address === "string") throw new Error("No free port was found")
  return address.port
}

function listen(port: number, host: string, answer: (caller: Socket) => void): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(answer)
    server.once("error", reject)
    server.listen(port, host, () => resolve(server))
  })
}
