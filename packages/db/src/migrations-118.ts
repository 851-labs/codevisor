import type { Migration } from "./migration-types.js"

export const migrations118: ReadonlyArray<Migration> = [
  {
    id: 118,
    name: "remember the harness of an agent on another machine so its thread avatar can show it",
    sql: `alter table conversation_participants add column harness_id text;`
  }
]
