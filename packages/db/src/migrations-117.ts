import type { Migration } from "./migration-types.js"

export const migrations117: ReadonlyArray<Migration> = [
  {
    id: 117,
    name: "remember replies whose file links still need capturing, so a crash can't skip them",
    sql: `
      create table pending_text_captures (
        item_id text not null references chat_items(id) on delete cascade,
        entry_key text not null,
        parent_id text not null,
        primary key (item_id, entry_key)
      ) without rowid;
    `
  }
]
