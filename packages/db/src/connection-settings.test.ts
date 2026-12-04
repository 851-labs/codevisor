import Database from "better-sqlite3"
import { expect, it, onTestFinished, vi } from "vitest"

import { configureConnection } from "./connection-settings.js"
import { compactOnceForIncrementalVacuum } from "./database-space.js"
import { tempDatabase } from "./test-support.js"

const memoryTempStore = 2

interface CallLog {
  readonly mock: {
    readonly calls: ReadonlyArray<ReadonlyArray<unknown>>
    readonly invocationCallOrder: ReadonlyArray<number>
  }
}

const order = (spy: CallLog, argument: string): number =>
  spy.mock.invocationCallOrder[spy.mock.calls.findIndex((call) => call[0] === argument)] ?? -1

it("keeps temporary pages in memory, except while compacting an old database once", () => {
  const sqlite = new Database(tempDatabase())
  onTestFinished(() => {
    sqlite.close()
  })
  sqlite.exec("create table notes (text text); insert into notes values ('kept')")
  const pragma = vi.spyOn(sqlite, "pragma")
  const exec = vi.spyOn(sqlite, "exec")

  compactOnceForIncrementalVacuum(sqlite, { filename: "", serverId: "machine-a" })
  configureConnection(sqlite)

  expect(order(pragma, "temp_store = FILE")).toBeLessThan(order(exec, "vacuum"))
  expect(order(exec, "vacuum")).toBeLessThan(order(pragma, "temp_store = MEMORY"))
  expect(sqlite.pragma("temp_store", { simple: true })).toBe(memoryTempStore)
  expect(sqlite.pragma("auto_vacuum", { simple: true })).toBe(2)
  expect(sqlite.prepare("select text from notes").pluck().get()).toBe("kept")
})
