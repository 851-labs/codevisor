import type { Migration } from "./migration-types.js"

export const migrations119: ReadonlyArray<Migration> = [
  {
    id: 119,
    name: "remember chats being erased so an interrupted delete finishes after a restart",
    sql: `
      create table session_erasures (
        session_id text primary key references sessions(id) on delete cascade,
        requested_at text not null
      );
    `
  }
]
