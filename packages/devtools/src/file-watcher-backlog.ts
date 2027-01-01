import { execFileSync } from "node:child_process"

const backlogGigabytes = 2
const kilobytesPerGigabyte = 1024 ** 2

export function warnAboutFileWatcherBacklog(
  processes: () => string = listProcesses,
  warn: (line: string) => void = console.warn
): void {
  const line = fileWatcherBacklog(processes())
  if (line !== undefined) warn(line)
}

export function fileWatcherBacklog(processes: string): string | undefined {
  const rows = processes
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.+)$/.exec(line))
    .map((match) => ({ kilobytes: Number(match?.[1] ?? 0), command: match?.[2] ?? "" }))
  const watcher = rows.find(({ command }) => command.endsWith("/fseventsd"))
  const gigabytes = (watcher?.kilobytes ?? 0) / kilobytesPerGigabyte
  if (gigabytes < backlogGigabytes) return undefined

  const isXcodeOpen = rows.some(({ command }) => command.endsWith("/MacOS/Xcode"))
  const culprit = isXcodeOpen
    ? "most likely Xcode, which can't keep up with the builds of all worktrees. Quitting Xcode frees it"
    : "a program that watches files and can't keep up. Quitting that program frees it"
  return `macOS holds ${Math.round(gigabytes)} GB of file changes for ${culprit}; ask the user before you do.`
}

function listProcesses(): string {
  if (process.platform !== "darwin") return ""
  try {
    return execFileSync("/bin/ps", ["-Ao", "rss=,comm="], { encoding: "utf8" })
  } catch {
    return ""
  }
}
