import { describe, expect, it, vi } from "vitest"

import { forgetEndedWindows, postgresRateLimitStorage } from "../../src/postgres-rate-limit.ts"
import { freshDatabase } from "./node-database.ts"

describe("Postgres auth rate limits", () => {
  it("counts each request atomically and opens a new window once the old one ends", async () => {
    const { connection } = await freshDatabase()
    const storage = postgresRateLimitStorage(connection.db)
    const rule = { window: 10, max: 3 }
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 })

    const first = await Promise.all(Array.from({ length: 5 }, () => storage.consume!("ip:a", rule)))
    expect(first.filter((decision) => decision.allowed)).toHaveLength(3)
    expect(first.find((decision) => !decision.allowed)?.retryAfter).toBe(10)

    vi.setSystemTime(1_000_000 + 10_000)
    expect((await storage.consume!("ip:a", rule)).allowed).toBe(true)
    expect(await storage.get("ip:a")).toEqual({ key: "ip:a", count: 1, lastRequest: 1_010_000 })

    await forgetEndedWindows(connection.db, 1_010_000 + 25 * 60 * 60 * 1000)
    expect(await storage.get("ip:a")).toBeNull()
    vi.useRealTimers()
  })
})
