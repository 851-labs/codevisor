import Database from "better-sqlite3"

import type { DatabaseHome } from "./database-home.js"
import { runDatabaseSave } from "./database-save-process.js"
import type { DatabasePlaces } from "./database-save.js"

export interface DatabaseSaverOptions {
  readonly save?: (places: DatabasePlaces) => Promise<void>
  readonly log?: (line: string) => void
}

const checkEveryMs = 15_000
const restPerSaveMs = 10

export const startDatabaseSaver = (
  { filename, savedCopy }: DatabaseHome,
  { save = runDatabaseSave, log = console.error }: DatabaseSaverOptions = {}
): (() => void) => {
  if (savedCopy === undefined) return () => undefined

  const watcher = new Database(filename, { readonly: true })
  let savedVersion: unknown
  let isFailing = false
  let timer: NodeJS.Timeout | undefined

  const saveOnce = async (version: unknown): Promise<void> => {
    try {
      await save({ filename, savedCopy })
      savedVersion = version
      isFailing = false
    } catch (cause) {
      if (!isFailing) log(`Could not save the database to ${savedCopy}: ${String(cause)}`)
      isFailing = true
    }
  }

  const check = async (): Promise<void> => {
    const version = watcher.pragma("data_version", { simple: true })
    const startedAt = performance.now()
    if (version !== savedVersion) await saveOnce(version)

    if (!watcher.open) return
    const restMs = (performance.now() - startedAt) * restPerSaveMs
    timer = setTimeout(() => void check(), Math.max(checkEveryMs, restMs)).unref()
  }
  void check()

  return () => {
    clearTimeout(timer)
    watcher.close()
  }
}
