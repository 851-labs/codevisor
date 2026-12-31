import { chmod, lstat, readdir, rm } from "node:fs/promises"
import { join } from "node:path"

export const removeTree = async (path: string): Promise<void> => {
  try {
    await removeAll(path)
  } catch (error) {
    if (!isPermissionError(error)) throw error
    await unlockDirectories(path)
    await removeAll(path)
  }
}

export const errorCodeOf = (error: unknown): string | undefined => {
  if (!(error instanceof Error) || !("code" in error)) return undefined
  return typeof error.code === "string" ? error.code : undefined
}

const removeAll = (path: string): Promise<void> => rm(path, { recursive: true, force: true })

const isPermissionError = (error: unknown): boolean => {
  const code = errorCodeOf(error)
  return code === "EACCES" || code === "EPERM" || code === "ENOTEMPTY"
}

const unlockDirectories = async (path: string): Promise<void> => {
  const stats = await lstat(path).catch(() => undefined)
  if (stats?.isDirectory() !== true) return

  await chmod(path, 0o700)
  for (const name of await readdir(path)) await unlockDirectories(join(path, name))
}
