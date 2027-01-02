import type { BackgroundTask, PromptQueueItem } from "@codevisor/api"

import type { PauseForMove } from "./paused-turns.js"
import type { SandboxPause } from "./sandbox-pause.js"
import { run, type CodevisorServerServices } from "./server-context.js"

export const restartNotice = (stoppedTasks: ReadonlyArray<string>): string =>
  [
    noticeOpening,
    "Codevisor restarted, which stopped your background tasks:",
    ...stoppedTasks.map((task) => `- ${task}`),
    "They won't report back. Re-run any you still need, then continue.",
    "</codevisor-event>"
  ].join("\n")

export const updateResumeNotice = (
  stoppedTasks: ReadonlyArray<string>,
  move?: PauseForMove
): string =>
  [
    noticeOpening,
    ...pauseReason(move),
    "Nothing you were doing was rejected — continue your work from where you left off. Any background processes you had running have probably stopped; restart any you still need.",
    ...stoppedTaskLines(stoppedTasks),
    "</codevisor-event>"
  ].join("\n")

export const sandboxPauseNotice = (
  pause: SandboxPause,
  stoppedTasks: ReadonlyArray<string>
): string =>
  [
    noticeOpening,
    sandboxWasPaused(pause),
    ...endedByPause(stoppedTasks),
    detachedToo,
    "</codevisor-event>"
  ].join("\n")

export const sandboxPauseNote = (pause: SandboxPause): string =>
  [noticeOpening, sandboxWasPaused(pause), detachedToo, "</codevisor-event>"].join("\n")

const sandboxWasPaused = ({ from, to }: SandboxPause): string =>
  `This sandbox was paused from ${from} to ${to}. Its files are as they were.`

const endedByPause = (stoppedTasks: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (stoppedTasks.length === 0) return ["Continue from where you left off."]
  return [
    "The pause ended these background commands:",
    ...stoppedTasks.map((task) => `- ${task}`),
    "They won't report back. Start again what you still need, then continue."
  ]
}

const detachedToo =
  "Anything you had started detached was ended too. Codevisor can't list that, so look for yourself if you left something running that way."

const pauseReason = (move: PauseForMove | undefined): ReadonlyArray<string> => {
  if (move === undefined) return ["You were paused while Codevisor updated."]
  if (!move.completed) {
    return [
      "You were paused while Codevisor tried to move its workspaces and cloned projects to another disk. The move didn't finish, so every file is still where it was."
    ]
  }
  return [
    "You were paused while Codevisor moved its workspaces and cloned projects to another disk.",
    `Old location: ${move.from}`,
    `New location: ${move.to}`,
    pathAdvice(move)
  ]
}

const pathAdvice = ({ root, from, to }: PauseForMove): string => {
  if (to === root)
    return `Use paths under ${root} from now on. ${from} links to it while that disk is connected.`
  return `Paths under ${root} still work, because it links to the new location. Commands may print the new location instead. Both are the same files.`
}

const stoppedTaskLines = (stoppedTasks: ReadonlyArray<string>): ReadonlyArray<string> =>
  stoppedTasks.length === 0
    ? []
    : ["These background tasks stopped:", ...stoppedTasks.map((task) => `- ${task}`)]

export const isRestartNotice = (item: PromptQueueItem): boolean =>
  item.origin === "system" && item.text.startsWith(noticeOpening)

export const taskDescriptions = (tasks: ReadonlyArray<BackgroundTask>): ReadonlyArray<string> =>
  tasks.map(({ description, command }) => commandLine(description, command))

const longestCommand = 300

export const commandLine = (description: string, command: string | undefined): string => {
  const said = oneLine(description)
  if (command === undefined || oneLine(command) === said) return said
  return `${said}: \`${oneLine(command).slice(0, longestCommand)}\``
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim()

export const sessionTaskDescriptions = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<ReadonlyArray<string>> => {
  const page = await run(services.db.getTranscriptPage(sessionId, undefined, 1))
  return taskDescriptions(page.backgroundTasks!)
}

export const queueRestartResumeOnce = async (
  services: CodevisorServerServices,
  sessionId: string,
  text: string
): Promise<void> => {
  const queued = await run(services.db.listPromptQueue(sessionId))
  if (queued.some(isRestartNotice)) return

  await queueSystemPromptFirst(services, sessionId, text)
}

export const queueSystemPromptFirst = async (
  services: CodevisorServerServices,
  sessionId: string,
  text: string
): Promise<void> => {
  const item = await run(
    services.db.createPromptQueueItem(sessionId, text, [], undefined, undefined, "system")
  )
  await run(services.db.reorderPromptQueue(sessionId, [item.id]))
}

const noticeOpening = `<codevisor-event type="session.restarted">`
