export interface SandboxPause {
  readonly from: string
  readonly to: string
}

const noticeOpening = `<codevisor-event type="session.restarted">`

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

const longestCommand = 300

export const commandLine = (description: string, command: string | undefined): string => {
  const said = oneLine(description)
  if (command === undefined || oneLine(command) === said) return said
  return `${said}: \`${oneLine(command).slice(0, longestCommand)}\``
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim()
