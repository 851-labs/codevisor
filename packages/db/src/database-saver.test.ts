import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { startDatabaseSaver } from "./database-saver.js"
import { tempDatabase } from "./test-support.js"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const savedDatabase = (save: () => Promise<void>) => {
  const filename = tempDatabase()
  const sqlite = new Database(filename)
  sqlite.pragma("journal_mode = WAL")
  sqlite.exec("create table notes (value text)")
  onTestFinished(() => void sqlite.close())

  const log = vi.fn()
  onTestFinished(startDatabaseSaver({ filename, savedCopy: `${filename}.saved` }, { save, log }))
  return { log, change: () => sqlite.exec("insert into notes values ('x')") }
}

const checkIntervalMs = 15_000

describe("startDatabaseSaver", () => {
  it("saves at the start and then only after a change", async () => {
    const save = vi.fn(async () => undefined)
    const { change } = savedDatabase(save)
    expect(save).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(checkIntervalMs)
    expect(save).toHaveBeenCalledTimes(1)

    change()
    await vi.advanceTimersByTimeAsync(checkIntervalMs - 1)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it("waits longer after a slow save", async () => {
    const save = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 6_000)))
    const { change } = savedDatabase(save)
    await vi.advanceTimersByTimeAsync(6_000)
    change()

    await vi.advanceTimersByTimeAsync(59_999)
    expect(save).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(save).toHaveBeenCalledTimes(2)
  })

  it("retries a failed save without a new change and reports it once", async () => {
    const save = vi.fn(async () => undefined)
    save.mockRejectedValueOnce(new Error("full")).mockRejectedValueOnce(new Error("full"))
    const { log } = savedDatabase(save)

    await vi.advanceTimersByTimeAsync(checkIntervalMs * 4)

    expect(save).toHaveBeenCalledTimes(3)
    expect(log).toHaveBeenCalledTimes(1)
  })
})
