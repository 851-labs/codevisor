import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createWriteStream, openSync, type WriteStream } from "node:fs"
import { mkdir, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { resolve } from "node:path"
import type { Readable } from "node:stream"
import { finished } from "node:stream/promises"
import { StringDecoder } from "node:string_decoder"

import {
  EXEC_DEFAULT_TIMEOUT_MS,
  EXEC_MAX_TIMEOUT_MS,
  ExecRequest,
  type ExecTask,
  type ExecTaskEvent,
  type MachineCallOrigin
} from "@codevisor/api"
import { expandFsPath, HttpFailure, stringField } from "@codevisor/machine-routes"
import { trackProcessTree } from "@codevisor/processes"
import { commandShell, shellInvocation } from "@codevisor/processes/commands"
import { Schema } from "effect"

export interface RunnerShellOptions {
  readonly dataDir: string
  readonly env?: () => NodeJS.ProcessEnv
  readonly lastWorkedAt?: () => Promise<string | null | undefined>
  readonly onTask?: (machineId: string, event: ExecTaskEvent) => void | Promise<void>
}

export interface ShellCommand {
  readonly taskId: string
  readonly command: string
  readonly description: string
  readonly pid: number | undefined
  readonly outputPath: string
  readonly startedAt: string
  readonly chatId: string | undefined
  readonly isAwaited: boolean
}

export type RunnerShell = ReturnType<typeof runnerShell>

export const runnerShell = ({
  dataDir,
  env = () => process.env,
  lastWorkedAt = async () => undefined,
  onTask
}: RunnerShellOptions) => {
  const directory = resolve(dataDir, "exec-tasks")
  const active = new Map<string, () => Promise<void>>()
  const commands = new Map<string, ShellCommand>()
  const tasks = new Map<string, OwnedTask>()
  let lastActiveAt: string | undefined
  let closed = false

  const ensureOpen = (signal: AbortSignal) => {
    signal.throwIfAborted()
    if (closed) throw new HttpFailure(503, "Shell is shutting down")
  }

  const backgroundReporter = (request: ExecRequest, owner: Owner) => {
    if (!request.run_in_background) return undefined

    const { machineId, sessionId } = owner
    let delivery = Promise.resolve()
    return (task: ExecTask, outputTail: string) => {
      tasks.set(task.taskId, { owner, task })
      if (sessionId === undefined || !onTask) return
      delivery = delivery
        .then(() => onTask(machineId, { sessionId, task, outputTail }))
        .catch(() => undefined)
    }
  }

  const exec = async (args: unknown, owner: Owner, signal: AbortSignal) => {
    const request = readCommand(args)
    const cwd = await workingDirectory(request.cwd)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    ensureOpen(signal)

    const task = newTask(request, cwd, directory)
    const { taskId, outputPath } = task
    const report = backgroundReporter(request, owner)
    const timeoutMs = commandTimeout(request.timeout)
    const job = launch(task, env(), report ? undefined : { signal, timeoutMs })
    const completed = job.done.then((result) => {
      active.delete(taskId)
      commands.delete(taskId)
      lastActiveAt = result.task.finishedAt
      report?.(result.task, result.output)
      return result
    })
    commands.set(taskId, {
      taskId,
      command: task.command,
      description: task.description,
      pid: job.pid,
      outputPath,
      startedAt: task.startedAt,
      chatId: owner.sessionId,
      isAwaited: report === undefined
    })
    active.set(taskId, async () => {
      job.stop()
      await completed
    })

    if (report) {
      report(task, "")
      return { taskId, outputPath }
    }
    const result = await completed
    signal.throwIfAborted()
    return {
      exitCode: result.task.exitCode,
      output: result.output,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      outputPath
    }
  }

  const owned = (taskId: string, origin: Owner) => {
    const entry = tasks.get(taskId)
    if (!entry || !sameOwner(entry.owner, origin))
      throw new HttpFailure(404, "No such task on this machine", "not_found")
    return entry.task
  }

  const invoke = async (
    path: string,
    args: unknown,
    { machineId, sessionId }: MachineCallOrigin,
    signal: AbortSignal
  ) => {
    ensureOpen(signal)
    if (!machineId || sessionId === "") throw new HttpFailure(403, "Missing shell caller")
    const owner = { machineId, sessionId }
    const taskId = stringField(args, "taskId") ?? ""
    switch (path) {
      case "codevisor.shell.exec":
        return exec(args, owner, signal)
      case "codevisor.shell.activity":
        return {
          running: active.size,
          ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
          lastWorkedAt: await lastWorkedAt()
        }
      case "codevisor.shell.task_get":
        return owned(taskId, owner)
      case "codevisor.shell.task_stop": {
        owned(taskId, owner)
        await active.get(taskId)?.()
        return owned(taskId, owner)
      }
      default:
        throw new HttpFailure(404, "Unknown shell operation")
    }
  }

  return {
    invoke,
    commands: (): ReadonlyArray<ShellCommand> => [...commands.values()],
    close: async () => {
      closed = true
      await Promise.all(Array.from(active.values(), (stop) => stop()))
    }
  }
}

type Owner = Pick<MachineCallOrigin, "machineId" | "sessionId">
interface OwnedTask {
  readonly owner: Owner
  readonly task: ExecTask
}

const sameOwner = (a: Owner, b: Owner) => a.machineId === b.machineId && a.sessionId === b.sessionId

const readCommand = (args: unknown) => {
  const decoded = Schema.decodeUnknownOption(ExecRequest)(args)
  if (decoded._tag === "None")
    throw new HttpFailure(400, "Invalid shell command", "invalid_command")
  const { command } = decoded.value
  if (!command.trim()) throw new HttpFailure(400, "command is empty", "invalid_command")
  if (command.includes("\0")) throw new HttpFailure(400, "Invalid shell command", "invalid_command")
  return decoded.value
}

const workingDirectory = async (requested: string | undefined) => {
  if (requested === undefined) return homedir()
  const cwd = await expandFsPath({ homeDirectory: async () => homedir() }, requested)
  const info = await stat(cwd).catch(() => undefined)
  if (!info?.isDirectory()) throw new HttpFailure(400, `No such directory: ${cwd}`, "invalid_cwd")
  return cwd
}

const commandTimeout = (timeout: number | undefined) => {
  if (timeout === undefined || !Number.isFinite(timeout) || timeout <= 0)
    return EXEC_DEFAULT_TIMEOUT_MS
  return Math.min(timeout, EXEC_MAX_TIMEOUT_MS)
}

const descriptionLimit = 80
const newTask = (request: ExecRequest, cwd: string, directory: string): ExecTask => {
  const taskId = randomUUID()
  return {
    taskId,
    command: request.command,
    description: request.description ?? request.command.slice(0, descriptionLimit),
    cwd,
    state: "running",
    startedAt: new Date().toISOString(),
    outputPath: resolve(directory, taskId + ".log")
  }
}

interface Foreground {
  readonly signal: AbortSignal
  readonly timeoutMs: number
}

type End = "exited" | "stopped" | "timeout"

const launch = (task: ExecTask, env: NodeJS.ProcessEnv, foreground?: Foreground) => {
  const start = performance.now()
  const log = createWriteStream(task.outputPath, { fd: openSync(task.outputPath, "wx", 0o600) })
  const child = spawnCommand(task, env, log)
  const output = new OutputTail()
  const end = Promise.withResolvers<End>()
  const stop = () => end.resolve("stopped")
  const closed = capture(child, log, output, end.resolve)
  const tree = trackChild(child, stop)
  const expired = foreground && setTimeout(() => end.resolve("timeout"), foreground.timeoutMs)
  foreground?.signal.addEventListener("abort", stop, { once: true })

  const done = end.promise.then(async (reason) => {
    clearTimeout(expired)
    foreground?.signal.removeEventListener("abort", stop)
    await stopTree(child, await tree, output)
    const exitCode = await closed
    const state = reason === "exited" ? "exited" : "stopped"
    const finishedAt = new Date().toISOString()
    return {
      task: { ...task, state, exitCode, finishedAt } satisfies ExecTask,
      output: output.text(foreground && task.outputPath),
      timedOut: reason === "timeout",
      durationMs: Math.round(performance.now() - start)
    }
  })
  return { pid: child.pid, stop, done }
}

const detached = process.platform !== "win32"

const spawnCommand = (task: ExecTask, env: NodeJS.ProcessEnv, log: WriteStream) => {
  try {
    return spawn(...shellInvocation(commandShell(env), task.command), {
      cwd: task.cwd,
      env,
      detached,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    })
  } catch (cause) {
    log.destroy()
    throw cause
  }
}

type ShellChild = ReturnType<typeof spawnCommand>

const trackChild = async (child: ShellChild, stop: () => void) => {
  if (!detached || child.pid === undefined) return undefined
  return trackProcessTree(child.pid, { detached }).catch(stop)
}

const graceMs = 2_000
const stopTree = async (
  child: ShellChild,
  tree: Awaited<ReturnType<typeof trackChild>>,
  output: OutputTail
) => {
  if (tree) {
    try {
      await tree.stop({ graceMs })
      return
    } catch {
      tree.dispose()
    }
  }
  const hasChild = child.pid !== undefined && child.pid > 1 && child.pid !== process.pid
  if (!hasChild) return
  const alive = child.exitCode === null && child.signalCode === null
  if (alive) child.kill("SIGKILL")
  if (!detached) return

  output.append("Could not verify the shell process tree.\n")
  child.stdout.destroy()
  child.stderr.destroy()
}

const capture = (
  child: ShellChild,
  log: WriteStream,
  output: OutputTail,
  finish: (reason: End) => void
) => {
  const closed = Promise.withResolvers<number | null>()
  const fail = (error: Error) => {
    output.append(error.message + "\n")
    finish("stopped")
  }
  const logged = finished(log).catch(fail)
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("error", fail)
    output.capture(stream)
    stream.pipe(log, { end: false })
  }
  child.once("error", (error) => {
    output.append(error.message + "\n")
    finish("exited")
  })
  child.once("exit", () => finish("exited"))
  child.once("close", (code) => {
    log.end()
    closed.resolve(child.pid === undefined ? null : code)
  })
  return Promise.all([closed.promise, logged]).then(([code]) => code)
}

const outputLimit = 30_000

class OutputTail {
  private tail = ""
  private dropped = 0

  capture(stream: Readable) {
    const decoder = new StringDecoder()
    stream.on("data", (chunk: Buffer) => this.append(decoder.write(chunk)))
    stream.on("end", () => this.append(decoder.end()))
  }

  append(text: string) {
    const combined = this.tail + text
    this.tail = combined.slice(-outputLimit)
    this.dropped += combined.length - this.tail.length
  }

  text(path?: string) {
    if (!this.dropped) return this.tail
    const where = path === undefined ? "" : `; the full output is in ${path}`
    return `[${this.dropped} earlier characters cut${where}]\n${this.tail}`
  }
}
