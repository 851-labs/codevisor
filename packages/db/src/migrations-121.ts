import type { Migration } from "./migration-types.js"

export const migrations121: ReadonlyArray<Migration> = [
  {
    id: 121,
    name: "keep what a chat still has to tell the agents watching it in the database",
    sql: `
      create table if not exists session_announcements (
        id integer primary key autoincrement,
        session_id text not null references sessions(id) on delete cascade,
        type text not null,
        detail text not null,
        created_at text not null
      );
      create index if not exists session_announcements_by_session
        on session_announcements(session_id, id);
      create table if not exists session_announced_actions (
        session_id text primary key references sessions(id) on delete cascade,
        action_kind text
      );
      create table if not exists session_event_wakes (
        subscriber_id text not null references sessions(id) on delete cascade,
        source_id text not null,
        primary key (subscriber_id, source_id)
      );
    `
  }
]
