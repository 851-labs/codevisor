import type { Migration } from "./migration-types.js"

export const migrations116: ReadonlyArray<Migration> = [
  {
    id: 116,
    name: "remember the last runner event saved for each chat, so a resent event is never saved twice",
    sql: `
      create table runner_event_receipts (
        journal_id text not null,
        route text not null,
        seq integer not null,
        primary key (journal_id, route)
      ) without rowid;
    `
  }
]
