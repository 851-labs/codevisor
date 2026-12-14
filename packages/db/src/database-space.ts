import type Database from "better-sqlite3"
import type { Effect } from "effect"

import { attempt, type DatabaseError } from "./errors.js"
import type { ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseConfig } from "./service.js"

export interface DatabaseSpaceService {
  readonly releaseFreeSpaceBatch: Effect.Effect<boolean, DatabaseError>
}

export const makeDatabaseSpaceService = ({ sqlite }: ServiceContext): DatabaseSpaceService => ({
  releaseFreeSpaceBatch: attempt("releaseFreeSpaceBatch", () => {
    const before = freePages(sqlite)
    if (before === 0) return false

    sqlite.pragma(`incremental_vacuum(${pagesPerBatch})`)
    const remaining = freePages(sqlite)
    return remaining > 0 && remaining < before
  })
})

export const compactOnceForIncrementalVacuum = (
  sqlite: Database.Database,
  config: CodevisorDatabaseConfig
): void => {
  if (releasesSpaceIncrementally(sqlite)) return

  reportCompaction(config, 0)
  try {
    sqlite.pragma("auto_vacuum = INCREMENTAL")
    sqlite.pragma("temp_store = FILE")
    sqlite.exec(compactSql)
  } catch (cause) {
    console.error(`Could not compact the database: ${String(cause)}`)
  } finally {
    sqlite.pragma("temp_store = MEMORY")
  }
  reportCompaction(config, 1)
}

const pagesPerBatch = 16

const freePages = (sqlite: Database.Database): number =>
  Number(sqlite.pragma("freelist_count", { simple: true }))

const incrementalAutoVacuum = 2

const compactSql = "vacuum"

const releasesSpaceIncrementally = (sqlite: Database.Database): boolean =>
  sqlite.pragma("auto_vacuum", { simple: true }) === incrementalAutoVacuum

const reportCompaction = (config: CodevisorDatabaseConfig, completed: number): void => {
  config.onDataUpgradeProgress?.({
    state: completed === 1 ? "completed" : "running",
    id: "incremental-vacuum-v1",
    name: "Freeing up disk space",
    completed,
    total: 1
  })
}
