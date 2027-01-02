import { rmSync } from "node:fs"

export function clearAway(folder, remove = rmSync) {
  try {
    remove(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  } catch (error) {
    console.warn(`${folder} stays behind: ${error.message}`)
  }
}
