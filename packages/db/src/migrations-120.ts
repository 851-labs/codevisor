import type { Migration } from "./migration-types.js"

export const migrations120: ReadonlyArray<Migration> = [
  {
    id: 120,
    name: "keep each chat's live turn, and the queued prompt it runs, in the database",
    sql: `
      create table if not exists session_turns (
        session_id text primary key references sessions(id) on delete cascade,
        turn_id text,
        started_at text not null
      );
      alter table prompt_queue_items add column app_contexts text;
      alter table prompt_queue_items add column claim_order integer;
    `
  }
]
