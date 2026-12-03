import { realpath, stat } from "node:fs/promises"
import { join } from "node:path"

import { gitWorkingChanges, type GitWorkingChanges } from "./git-working-changes.js"

export interface CheckoutChanges {
  readonly realDirectory: string
  readonly changes: GitWorkingChanges
  readonly modifiedAt: Readonly<Record<string, string>>
}

export const checkoutChanges = async (
  directory: string,
  env?: NodeJS.ProcessEnv
): Promise<CheckoutChanges> => {
  const realDirectory = await realpath(directory)
  const changes = await gitWorkingChanges(directory, env)
  const times = await Promise.all(
    changes.files.map(async (file) => [file.path, await modifiedAt(join(directory, file.path))])
  )
  return {
    realDirectory,
    changes,
    modifiedAt: Object.fromEntries(times.filter(([, time]) => time !== undefined))
  }
}

const modifiedAt = async (path: string): Promise<string | undefined> => {
  try {
    return (await stat(path)).mtime.toISOString()
  } catch {
    return undefined
  }
}
