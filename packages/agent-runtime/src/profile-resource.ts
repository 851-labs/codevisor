import { link, stat, symlink } from "node:fs/promises"

import { isRecord } from "@codevisor/api"

export const linkProfileResource = async (
  source: string,
  destination: string,
  kind?: "file" | "directory"
): Promise<void> => {
  try {
    if (process.platform !== "win32") return await symlink(source, destination)
    const directory =
      kind === "directory" || (kind === undefined && (await stat(source)).isDirectory())
    if (directory) return await symlink(source, destination, "junction")
    await linkWindowsFile(source, destination)
  } catch (cause) {
    if (!isRecord(cause) || cause.code !== "EEXIST") throw cause
  }
}

const linkWindowsFile = async (source: string, destination: string): Promise<void> => {
  try {
    await symlink(source, destination, "file")
  } catch (cause) {
    if (!isRecord(cause) || cause.code !== "EPERM") throw cause
    try {
      await link(source, destination)
    } catch (failure) {
      if (!isRecord(failure) || failure.code !== "ENOENT") throw failure
    }
  }
}
