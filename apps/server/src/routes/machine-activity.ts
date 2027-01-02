import type { BackgroundTask, TranscriptPage } from "@codevisor/api"

import type { BackgroundCommand } from "../infra/background-work.js"
import type { RunningCommand } from "../infra/exec-tasks.js"
import { run, type CodevisorServerServices } from "../server-context.js"

export interface MachineActivity {
  readonly running: number
  readonly lastActiveAt?: string
  readonly lastWorkedAt: string | null
}

export const machineActivity = async (
  services: CodevisorServerServices,
  now = Date.now
): Promise<MachineActivity> => {
  const { running, lastActiveAt } = services.execTasks!.activity()
  const commands = services.execTasks!.commands()
  const awaited = commands.some(({ isAwaited }) => isAwaited)
  const background = [
    ...(await Promise.all(
      commands.filter(({ isAwaited }) => !isAwaited).map((command) => spawned(services, command))
    )),
    ...(await listedByAgents(services))
  ]
  const worked = await services.backgroundWork?.lastWorkedAt(background)
  return {
    running,
    ...(lastActiveAt === undefined ? {} : { lastActiveAt: lastActiveAt.toISOString() }),
    lastWorkedAt: isoOf(awaited ? now() : worked)
  }
}

const isoOf = (time: number | undefined): string | null =>
  time === undefined ? null : new Date(time).toISOString()

const spawned = async (
  services: CodevisorServerServices,
  { taskId, chat, pid, outputPath, startedAt }: RunningCommand
): Promise<BackgroundCommand> => {
  const page = await latestPage(services, chat)
  return {
    id: taskId,
    startedAt: startedAt.getTime(),
    lastTurnAt: Math.max(startedAt.getTime(), lastTurnIn(page)),
    process: { kind: "spawned", pid, outputPath }
  }
}

const listedByAgents = async (
  services: CodevisorServerServices
): Promise<ReadonlyArray<BackgroundCommand>> => {
  const chats = await run(services.db.listUnsettledSessions)
  const pages = await Promise.all(chats.map((chat) => latestPage(services, chat)))
  return pages.flatMap((page) =>
    (page?.backgroundTasks ?? []).map((task) => listed(task, lastTurnIn(page)))
  )
}

const listed = (task: BackgroundTask, lastTurnAt: number): BackgroundCommand => {
  const startedAt = task.startedAt === undefined ? lastTurnAt : Date.parse(task.startedAt)
  return {
    id: task.id,
    startedAt,
    lastTurnAt: Math.max(startedAt, lastTurnAt),
    process: { kind: task.taskType === "subagent" ? "agent" : "listed" }
  }
}

const latestPage = async (
  services: CodevisorServerServices,
  chat: string | undefined
): Promise<TranscriptPage | undefined> => {
  if (chat === undefined) return undefined
  return run(services.db.getTranscriptPage(chat, undefined, 1)).catch(() => undefined)
}

const lastTurnIn = (page: TranscriptPage | undefined): number => {
  const last = page?.items.at(-1)
  return last === undefined ? 0 : Date.parse(last.endedAt ?? last.updatedAt)
}
