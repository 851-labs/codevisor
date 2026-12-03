import { readFileSync } from "node:fs"

const O_CLOEXEC = 0o2000000

export const closesOnExec = (fdinfo: string): boolean => {
  const flags = /^flags:\s+([0-7]+)$/m.exec(fdinfo)?.[1]
  return flags !== undefined && (Number.parseInt(flags, 8) & O_CLOEXEC) !== 0
}

export const ensureNotInheritable = (
  fd: number,
  platform: NodeJS.Platform = process.platform,
  readInfo: (path: string) => string = (path) => readFileSync(path, "utf8")
): void => {
  if (platform !== "linux") return
  if (!closesOnExec(readInfo(`/proc/self/fdinfo/${String(fd)}`))) {
    throw new Error("The runner's connection to the server could be inherited by what it starts")
  }
}
