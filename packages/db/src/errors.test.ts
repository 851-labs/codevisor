import Database from "better-sqlite3"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { attempt } from "./errors.js"

describe("database failures", () => {
  it("keep SQLite's own code, so a vague message can still be traced", () => {
    const db = new Database(":memory:")
    db.exec("create table chats (id text primary key); insert into chats values ('one')")

    const failure = Effect.runSync(
      attempt("createChat", () => db.exec("insert into chats values ('one')")).pipe(Effect.flip)
    )
    db.close()

    expect(failure).toMatchObject({
      operation: "createChat",
      sqliteCode: "SQLITE_CONSTRAINT_PRIMARYKEY"
    })
  })
})
