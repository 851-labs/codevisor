import { execFile } from "node:child_process"
import { lstat, readdir } from "node:fs/promises"
import { join } from "node:path"

import { withPriority } from "./low-priority.js"

export type DirectorySize = (directory: string) => Promise<number | undefined>

export const directorySize: DirectorySize = (directory) => cachedDirectorySize(directory)

export const makeDirectorySize = (
  measure: DirectorySize = process.platform === "win32" ? measureDirectoryFiles : measureWithDu,
  now: () => number = Date.now
): DirectorySize => {
  const measurements = new Map<string, Measurement>()
  return (directory) => {
    const cached = measurements.get(directory)
    if (cached !== undefined && isFresh(cached, now())) return cached.bytes

    const measurement = { startedAt: now(), bytes: measure(directory) }
    measurements.set(directory, measurement)
    return measurement.bytes
  }
}

interface Measurement {
  readonly startedAt: number
  readonly bytes: Promise<number | undefined>
}

const freshForMs = 60_000
const bytesPerKilobyte = 1024

const isFresh = (measurement: Measurement, at: number): boolean =>
  at - measurement.startedAt < freshForMs

export const measureDirectoryFiles: DirectorySize = async (root) => {
  const directories = [root]
  let total = 0
  while (directories.length > 0) {
    const directory = directories.pop()!
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => undefined)
    if (entries === undefined) {
      if (directory === root) return undefined
      continue
    }
    for (let offset = 0; offset < entries.length; offset += 32) {
      const files: Promise<number>[] = []
      for (const entry of entries.slice(offset, offset + 32)) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) directories.push(path)
        if (entry.isFile())
          files.push(
            lstat(path).then(
              (info) => info.size,
              () => 0
            )
          )
      }
      for (const size of await Promise.all(files)) total += size
    }
  }
  return total
}

const measureWithDu: DirectorySize = (directory) => {
  const command = withPriority("du", ["-sk", directory], "utility")
  return new Promise((resolve) => {
    execFile(command.command, [...command.args], { encoding: "utf8" }, (_error, stdout) =>
      resolve(bytesFromDu(stdout))
    )
  })
}

const bytesFromDu = (stdout: string): number | undefined => {
  const kilobytes = Number.parseInt(stdout.trim().split("\n").at(-1) ?? "", 10)
  if (!Number.isFinite(kilobytes)) return undefined
  return kilobytes * bytesPerKilobyte
}

const cachedDirectorySize = makeDirectorySize()
