import type { CloudQueries } from "@codevisor/cloud-db"
import { authRateLimit } from "@codevisor/cloud-db/schema"
import type { RateLimit } from "better-auth"
import { eq, lt, sql } from "drizzle-orm"

import type { RateLimitStorage } from "./env.js"

export const postgresRateLimitStorage = (db: CloudQueries): RateLimitStorage => ({
  get: async (key) => {
    const [row] = await db.select().from(authRateLimit).where(eq(authRateLimit.key, key)).limit(1)
    return row === undefined ? null : rateLimitOf(row)
  },
  set: async (key, value) => {
    const row = { key, count: value.count, windowStart: value.lastRequest }
    await db
      .insert(authRateLimit)
      .values(row)
      .onConflictDoUpdate({
        target: authRateLimit.key,
        set: { count: row.count, windowStart: row.windowStart }
      })
  },
  consume: async (key, rule) => {
    const now = Date.now()
    const windowMs = rule.window * millisecondsPerSecond
    const counted = await countRequest(db, key, now, windowMs)
    if (counted.count <= rule.max) return { allowed: true, retryAfter: null }

    return { allowed: false, retryAfter: secondsUntil(counted.windowStart + windowMs, now) }
  }
})

export const forgetEndedWindows = async (db: CloudQueries, now: number): Promise<void> => {
  await db.delete(authRateLimit).where(lt(authRateLimit.windowStart, now - retentionMs))
}

const millisecondsPerSecond = 1_000
const retentionMs = 24 * 60 * 60 * 1000

interface CountedWindow {
  readonly count: number
  readonly windowStart: number
}

const countRequest = async (
  db: CloudQueries,
  key: string,
  now: number,
  windowMs: number
): Promise<CountedWindow> => {
  const ended = sql`${authRateLimit.windowStart} <= ${now - windowMs}`
  const [row] = await db
    .insert(authRateLimit)
    .values({ key, count: 1, windowStart: now })
    .onConflictDoUpdate({
      target: authRateLimit.key,
      set: {
        count: sql`CASE WHEN ${ended} THEN 1 ELSE ${authRateLimit.count} + 1 END`,
        windowStart: sql`CASE WHEN ${ended} THEN ${now} ELSE ${authRateLimit.windowStart} END`
      }
    })
    .returning({ count: authRateLimit.count, windowStart: authRateLimit.windowStart })
  return row ?? { count: 1, windowStart: now }
}

const rateLimitOf = (row: typeof authRateLimit.$inferSelect): RateLimit => ({
  key: row.key,
  count: row.count,
  lastRequest: row.windowStart
})

const secondsUntil = (deadline: number, now: number): number =>
  Math.max(1, Math.ceil((deadline - now) / millisecondsPerSecond))
