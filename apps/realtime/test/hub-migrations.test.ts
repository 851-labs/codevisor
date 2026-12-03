import { env, runInDurableObject } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { migrateHubStorage } from "../src/hub-migrations.js"
import { HUB_MIGRATIONS } from "../src/hub-schema.js"

const withHub = <Result>(callback: (storage: DurableObjectStorage) => Result): Promise<Result> =>
  runInDurableObject(env.USER_HUB.get(env.USER_HUB.idFromName(crypto.randomUUID())), (_, state) =>
    callback(state.storage)
  )

const version = (storage: DurableObjectStorage) => storage.kv.get<number>("schema_version")

const tableExists = (storage: DurableObjectStorage, name: string): boolean =>
  storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name)
    .toArray().length === 1

describe("hub storage migrations", () => {
  it("leave a newer schema alone when older code runs, so newer code can come back", async () => {
    await withHub((storage) => {
      const newer = [...HUB_MIGRATIONS, "CREATE TABLE added_later (id TEXT)"]
      migrateHubStorage(storage, newer)

      migrateHubStorage(storage, HUB_MIGRATIONS)
      expect(version(storage)).toBe(newer.length)

      expect(() => migrateHubStorage(storage, newer)).not.toThrow()
    })
  })

  it("keep each step's change and its version together when a later step fails", async () => {
    await withHub((storage) => {
      const failing = [
        ...HUB_MIGRATIONS,
        "CREATE TABLE first_step (id TEXT)",
        "CREATE TABLE second_step (id TEXT); SELECT * FROM missing_table"
      ]
      expect(() => migrateHubStorage(storage, failing)).toThrow()
      expect(version(storage)).toBe(HUB_MIGRATIONS.length + 1)
      expect(tableExists(storage, "first_step")).toBe(true)
      expect(tableExists(storage, "second_step")).toBe(false)

      const fixed = [...failing.slice(0, -1), "CREATE TABLE second_step (id TEXT)"]
      migrateHubStorage(storage, fixed)
      expect(version(storage)).toBe(fixed.length)
      expect(tableExists(storage, "second_step")).toBe(true)
    })
  })
})
