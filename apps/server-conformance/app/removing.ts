import { rmSync } from "node:fs"

export const removeSoon = (path: string): void =>
  rmSync(path, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 })
