import Database from "better-sqlite3"

import { countRows } from "./common-rows.js"

export const skipLostRevisions = (filename: string): void => {
  const sqlite = new Database(filename)
  try {
    if (!hasSyncJournal(sqlite)) return
    sqlite.transaction(() => {
      sqlite.prepare(skipSql.sessions).run(skippedRevisions)
      sqlite.exec(skipSql.sessionFloors)
      sqlite.exec(skipSql.startEvents)
      sqlite.prepare(skipSql.events).run(skippedRevisions)
      sqlite.exec(skipSql.globalFloor)
    })()
  } finally {
    sqlite.close()
  }
}

const skippedRevisions = 1_000_000

const journalTables = 4

const hasSyncJournal = (sqlite: Database.Database): boolean =>
  countRows.one(sqlite.prepare(journalTablesSql).get()).count === journalTables

const journalTablesSql = `
  select count(*) as count from sqlite_schema
  where type = 'table' and name in ('sessions', 'events', 'session_events', 'sync_watermarks')`

const skipSql = {
  sessions: "update sessions set revision = revision + ?",
  sessionFloors: `
    insert into sync_watermarks (subject_id, floor)
    select 'session:' || id, revision from sessions where true
    on conflict(subject_id) do update set floor = excluded.floor`,
  startEvents: `
    insert into sqlite_sequence (name, seq)
    select 'events', 0 where not exists (select 1 from sqlite_sequence where name = 'events')`,
  events: "update sqlite_sequence set seq = seq + ? where name = 'events'",
  globalFloor: `
    insert into sync_watermarks (subject_id, floor)
    select 'global', seq from sqlite_sequence where name = 'events'
    on conflict(subject_id) do update set floor = excluded.floor`
}
