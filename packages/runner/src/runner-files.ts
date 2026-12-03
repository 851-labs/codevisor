import { statSync } from "node:fs"

export interface PinnedRunnerFiles {
  readonly unchanged: () => boolean
}

export const pinRunnerFiles = (entry: string): PinnedRunnerFiles => {
  const booted = identify(entry)
  return {
    unchanged: () => {
      const current = identify(entry)
      return booted !== undefined && current === booted
    }
  }
}

const identify = (path: string): string | undefined => {
  try {
    const stats = statSync(path, { bigint: true })
    return `${String(stats.dev)}:${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeNs)}`
  } catch {
    return undefined
  }
}
