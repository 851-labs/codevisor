import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import type { RuntimeEvent, RuntimeEventSink } from "@codevisor/agent-runtime"
import { BackgroundTasksPayload, type BackgroundTask } from "@codevisor/api"
import {
  commandLine,
  sandboxPauseNote,
  sandboxPauseNotice,
  type SandboxPause
} from "@codevisor/chat-core/sandbox-pause-words"
import {
  listedCommand,
  makeBackgroundWork,
  programCommand,
  type BackgroundCommand,
  type BackgroundWork
} from "@codevisor/processes/background-work"
import { Option, Schema } from "effect"

import type { ChatBindings } from "./chat-bindings.js"
import type { ShellCommand } from "./runner-shell.js"

export const WORK_FILE = "background-work.json"

const WorkFile = Schema.Struct({
  machineStartedAt: Schema.Number,
  seenAt: Schema.String,
  lastWorkedAt: Schema.optionalKey(Schema.String),
  commands: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  untold: Schema.optionalKey(
    Schema.Struct({ from: Schema.String, to: Schema.String, chats: Schema.Array(Schema.String) })
  )
})
type WorkFile = typeof WorkFile.Type

export interface RunnerWork {
  readonly sinkFor: (chatId: string, sink: RuntimeEventSink) => RuntimeEventSink
  readonly lastWorkedAt: () => Promise<string | null>
  readonly watch: () => () => void
  readonly endedByPause: () => ReadonlyArray<{ readonly chatId: string; readonly text: string }>
  readonly withPauseNote: (chatId: string, text: string) => string
}

export interface RunnerWorkOptions {
  readonly dataDir: string
  readonly bindings: Pick<ChatBindings, "all">
  readonly commands: () => ReadonlyArray<ShellCommand>
  readonly work?: BackgroundWork
  readonly machineStartedAt?: () => number | undefined
  readonly now?: () => number
}

const clockDriftMs = 5_000
const measureEveryMs = 2 * 60_000

export const runnerWork = (options: RunnerWorkOptions): RunnerWork => {
  const now = options.now ?? Date.now
  const work = options.work ?? makeBackgroundWork()
  const machineStartedAt = (options.machineStartedAt ?? startOfMachine)()
  const path = join(options.dataDir, WORK_FILE)
  const tasks = new Map<string, ReadonlyArray<BackgroundTask>>()
  const turns = new Map<string, number>()
  const startedAt = now()
  let workedAt: string | undefined

  const before = readWork(path)
  const pause = pauseSince(before, machineStartedAt, now())
  const ended = pause === undefined ? {} : before!.commands
  let untold = untoldAfter(before, pause, ended, options.bindings)

  const save = (): void => {
    if (machineStartedAt === undefined) return
    writeWork(path, {
      machineStartedAt,
      seenAt: new Date(now()).toISOString(),
      ...(workedAt === undefined ? {} : { lastWorkedAt: workedAt }),
      commands: listedByChat(tasks, options.commands()),
      ...(untold === undefined ? {} : { untold })
    })
  }

  const observe = (chatId: string, event: RuntimeEvent): void => {
    if (event.kind !== "session.updated") return
    if (turnStateOf(event.payload) !== undefined) turns.set(chatId, now())
    const listed = Option.getOrUndefined(decodeTasks(event.payload))
    if (listed === undefined) return
    tasks.set(chatId, listed.backgroundTasks)
    save()
  }

  const lastTurnOf = (chatId: string) => turns.get(chatId) ?? startedAt

  const running = (): ReadonlyArray<BackgroundCommand> => {
    const codex = options.bindings.all().filter(([, { harnessId }]) => harnessId === "codex")
    const codexTurns = codex.map(([chatId]) => lastTurnOf(chatId))
    return [
      ...options.commands().map(spawned(lastTurnOf)),
      ...[...tasks].flatMap(([chatId, listed]) =>
        listed.map((task) => listedCommand(task, lastTurnOf(chatId)))
      ),
      ...(codexTurns.length === 0 ? [] : [programCommand("codex", Math.max(...codexTurns))])
    ]
  }

  const measure = async (): Promise<string | null> => {
    const isAwaited = options.commands().some((command) => command.isAwaited)
    const measured = await work.lastWorkedAt(running())
    const worked = isAwaited ? now() : measured
    workedAt = worked === undefined ? undefined : new Date(worked).toISOString()
    save()
    return workedAt ?? null
  }

  const look = () => void measure().catch(() => undefined)

  return {
    sinkFor: (chatId, sink) => (event) => {
      observe(chatId, event)
      return sink(event)
    },
    lastWorkedAt: measure,
    watch: () => {
      look()
      const timer = setInterval(look, measureEveryMs)
      timer.unref()
      return () => clearInterval(timer)
    },
    endedByPause: () => {
      if (pause === undefined) return []
      save()
      return Object.entries(ended)
        .filter(([, lines]) => lines.length > 0)
        .map(([chatId, lines]) => ({ chatId, text: sandboxPauseNotice(pause, lines) }))
    },
    withPauseNote: (chatId, text) => {
      if (untold === undefined || !untold.chats.includes(chatId) || text.startsWith("/"))
        return text
      const note = sandboxPauseNote(untold)
      untold = { ...untold, chats: untold.chats.filter((chat) => chat !== chatId) }
      save()
      return `${note}\n\n${text}`
    }
  }
}

const spawned =
  (lastTurnOf: (chatId: string) => number) =>
  ({ taskId, pid, outputPath, startedAt, chatId }: ShellCommand): BackgroundCommand => {
    const began = Date.parse(startedAt)
    return {
      id: taskId,
      startedAt: began,
      lastTurnAt: chatId === undefined ? began : Math.max(began, lastTurnOf(chatId)),
      process: { kind: "spawned", pid, outputPath }
    }
  }

const listedByChat = (
  tasks: ReadonlyMap<string, ReadonlyArray<BackgroundTask>>,
  commands: ReadonlyArray<ShellCommand>
): Record<string, ReadonlyArray<string>> => {
  const lines: Record<string, ReadonlyArray<string>> = {}
  const add = (chatId: string, line: string): void => {
    lines[chatId] = [...(lines[chatId] ?? []), line]
  }
  for (const [chatId, listed] of tasks)
    for (const { description, command } of listed) add(chatId, commandLine(description, command))
  for (const { chatId, isAwaited, description, command } of commands)
    if (chatId !== undefined && !isAwaited) add(chatId, commandLine(description, command))
  return lines
}

const pauseSince = (
  before: WorkFile | undefined,
  machineStartedAt: number | undefined,
  now: number
): SandboxPause | undefined => {
  if (before === undefined || machineStartedAt === undefined) return undefined
  if (machineStartedAt - before.machineStartedAt < clockDriftMs) return undefined
  return { from: before.seenAt, to: new Date(now).toISOString() }
}

const untoldAfter = (
  before: WorkFile | undefined,
  pause: SandboxPause | undefined,
  ended: Record<string, ReadonlyArray<string>>,
  bindings: Pick<ChatBindings, "all">
): WorkFile["untold"] => {
  if (pause === undefined) return before?.untold
  const chats = bindings.all().map(([chatId]) => chatId)
  return { ...pause, chats: chats.filter((chatId) => (ended[chatId] ?? []).length === 0) }
}

const turnStateOf = (payload: unknown): unknown =>
  typeof payload === "object" && payload !== null ? Reflect.get(payload, "turnState") : undefined

const decodeTasks = Schema.decodeUnknownOption(BackgroundTasksPayload)
const decodeWork = Schema.decodeUnknownOption(WorkFile)

const readWork = (path: string): WorkFile | undefined => {
  try {
    return Option.getOrUndefined(decodeWork(JSON.parse(readFileSync(path, "utf8"))))
  } catch {
    return undefined
  }
}

const writeWork = (path: string, file: WorkFile): void => {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 })
  renameSync(temporary, path)
}

const ticksPerSecond = 100

export const startOfMachine = (folder = "/proc"): number | undefined => {
  try {
    const boot = /^btime (\d+)$/m.exec(readFileSync(`${folder}/stat`, "utf8"))?.[1]
    const first = readFileSync(`${folder}/1/stat`, "utf8")
    const ticks = first.slice(first.lastIndexOf(")") + 2).split(" ")[19]
    if (boot === undefined || ticks === undefined) return undefined
    return (Number(boot) + Number(ticks) / ticksPerSecond) * 1000
  } catch {
    return undefined
  }
}
