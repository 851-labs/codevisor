import type Database from "better-sqlite3"
import type { Effect } from "effect"

import {
  forgetDeferredArchive,
  forgetDeferredArchivesIn,
  type DeferredArchivesService
} from "./deferred-archives.js"
import type { DatabaseError } from "./errors.js"
import { retireSessionTurn, retireWorkspaceTurns } from "./session-turn-retire.js"

export interface SessionStandingService extends DeferredArchivesService {
  readonly retireSessionTurn: (id: string) => Effect.Effect<void, DatabaseError>
  readonly archiveSession: (id: string) => Effect.Effect<void, DatabaseError>
  readonly detachSession: (id: string) => Effect.Effect<void, DatabaseError>
}

export const afterWorkspaceArchive = (
  sqlite: Database.Database,
  workspaceId: string,
  changedAt: string
): void => {
  forgetDeferredArchivesIn(sqlite, workspaceId)
  retireWorkspaceTurns(sqlite, workspaceId, changedAt)
}

export const archiveSession = (
  sqlite: Database.Database,
  sessionId: string,
  changedAt: string
): void => {
  sqlite.prepare(archiveSql.archive).run(changedAt, sessionId)
  forgetDeferredArchive(sqlite, sessionId)
  retireSessionTurn(sqlite, sessionId, changedAt)
}

export const detachSession = (sqlite: Database.Database, sessionId: string): void => {
  sqlite.prepare(archiveSql.detach).run(sessionId)
}

const archiveSql = {
  detach: "update sessions set is_detached = 1 where id = ? and is_detached = 0",
  archive: "update sessions set is_archived = 1, archived_at = ? where id = ? and is_archived = 0"
}
