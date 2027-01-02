import type { Migration } from "./migration-types.js"

export const migrations125: ReadonlyArray<Migration> = [
  {
    id: 125,
    name: "remember agent start results",
    leavesNothingBehind: true,
    sql: `
      create table agent_start_receipts (
        machine text not null,
        caller text not null,
        action text not null,
        response text not null,
        primary key(machine, caller, action)
      );
    `
  }
]
