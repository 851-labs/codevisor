import { expect, it } from "vitest"

import { cronSchedule, oneShotSchedule, parseCron, parseLocalTime } from "./clock-schedules.js"

it("resumes a minute schedule after a day offline with one delivery at the latest boundary", () => {
  const cron = parseCron("* * * * *", "UTC")
  if (typeof cron === "string") throw new Error(cron)
  const schedule = cronSchedule(cron, Date.parse("2026-11-13T00:00:00Z"))
  const thousandth = Date.parse("2026-11-13T16:40:00Z")
  expect(schedule.due(undefined, thousandth)).toEqual({ scheduledFor: thousandth, missedRuns: 999 })
  const now = Date.parse("2026-11-14T00:00:00Z")
  expect(schedule.due(undefined, now)).toEqual({ scheduledFor: now, missedRuns: 1_000 })
  expect(schedule.due(now, now)).toBeUndefined()
  expect(schedule.nextAfter(now)).toBe(now + 60_000)
})

it("keeps explicit offsets distinct at the repeated local hour and respects the delivery cursor", () => {
  const zone = "America/Los_Angeles"
  const early = parseLocalTime("2026-11-01T01:30:00-07:00", zone)
  const late = parseLocalTime("2026-11-01T01:30:00-08:00", zone)
  if (early === undefined || late === undefined) throw new Error("Expected both times to parse")
  expect(late - early).toBe(3_600_000)
  const schedule = oneShotSchedule(late)
  expect(schedule.due(undefined, early)).toBeUndefined()
  expect(schedule.nextAfter(early)).toBe(late)
  expect(schedule.due(undefined, late)).toEqual({ scheduledFor: late, missedRuns: 0 })
  expect(schedule.due(late, late)).toBeUndefined()
  expect(schedule.nextAfter(late)).toBeUndefined()
})
