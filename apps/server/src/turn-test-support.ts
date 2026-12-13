import { dirname, join } from "node:path"

import { canonicalUuid } from "@codevisor/db"
import Database from "better-sqlite3"

import type { CodevisorServerServices } from "./server.js"

const writeDatabase = (
  services: CodevisorServerServices,
  write: (sqlite: Database.Database) => void
): void => {
  const sqlite = new Database(join(dirname(services.attachments.root), "codevisor.sqlite"), {
    timeout: 5000
  })
  try {
    write(sqlite)
  } finally {
    sqlite.close()
  }
}

export const markTurnLive = (
  services: CodevisorServerServices,
  rawSessionId: string,
  turnId = "live-turn"
): void =>
  writeDatabase(services, (sqlite) => {
    sqlite
      .prepare(
        `insert into session_turns (session_id, turn_id, started_at) values (?, ?, ?)
         on conflict(session_id) do update set turn_id = excluded.turn_id`
      )
      .run(canonicalUuid(rawSessionId), turnId, new Date().toISOString())
  })

export const markTurnEnded = (services: CodevisorServerServices, rawSessionId: string): void =>
  writeDatabase(services, (sqlite) => {
    sqlite
      .prepare("delete from session_turns where session_id = ?")
      .run(canonicalUuid(rawSessionId))
  })

export const markAllTurnsEnded = (services: CodevisorServerServices): void =>
  writeDatabase(services, (sqlite) => {
    sqlite.prepare("delete from session_turns").run()
  })
