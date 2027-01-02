import Database from "better-sqlite3"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { makeDatabase } from "./index.js"
import { migrations } from "./migrations.js"
import { run, tempDatabase } from "./test-support.js"

const newestInTheLastPublishedServer = 121

const reasonsToSearchTheWholeDatabase: ReadonlyArray<{ id: number; reason: string }> = []

const databaseOfTheLastPublishedServer = (serverId: string): string => {
  const filename = tempDatabase()
  const sqlite = new Database(filename)
  try {
    sqlite.pragma("foreign_keys = OFF")
    sqlite.exec("create table schema_migrations (id integer primary key, name text not null)")
    for (const migration of migrations) {
      if (migration.id > newestInTheLastPublishedServer) break
      sqlite.exec(migration.sql)
      migration.run?.(sqlite, { filename, serverId })
      sqlite
        .prepare("insert into schema_migrations (id, name) values (?, ?)")
        .run(migration.id, migration.name)
    }
    sqlite
      .prepare("insert into instance_meta (key, value) values ('adopted-server-id', ?)")
      .run(serverId)
  } finally {
    sqlite.close()
  }
  return filename
}

describe("a new migration", () => {
  it("is marked as leaving nothing behind, or says here why everybody has to wait for the search", () => {
    const unmarked = migrations.filter(
      ({ id, leavesNothingBehind }) =>
        id > newestInTheLastPublishedServer && leavesNothingBehind !== true
    )
    expect(unmarked.map(({ id }) => id)).toEqual(
      reasonsToSearchTheWholeDatabase.map(({ id }) => id)
    )
  })

  it("lets a database of the last published server open without reading all of it", async () => {
    const serverId = "stable"
    const filename = databaseOfTheLastPublishedServer(serverId)
    const prepare = vi.spyOn(Database.prototype, "prepare")
    const pragma = vi.spyOn(Database.prototype, "pragma")
    onTestFinished(() => {
      prepare.mockRestore()
      pragma.mockRestore()
    })

    const db = await run(makeDatabase({ filename, serverId }))
    onTestFinished(() => run(db.close))

    expect(pragma.mock.calls.some(([sql]) => sql === "foreign_key_check")).toBe(false)
    expect(prepare.mock.calls.some(([sql]) => sql.includes("update events set server_id"))).toBe(
      false
    )
  })
})
