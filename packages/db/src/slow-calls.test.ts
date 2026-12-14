import { expect, it, vi } from "vitest"

import {
  slowDatabaseCallMs,
  slowDatabaseCallReportEveryMs,
  timedDatabaseCall
} from "./slow-calls.js"

const callLasting = (operation: string, startedAt: number, elapsed: number): void => {
  const clock = vi.spyOn(performance, "now")
  clock.mockReturnValueOnce(startedAt).mockReturnValueOnce(startedAt + elapsed)
  timedDatabaseCall(operation, () => undefined)
}

it("reports a call that held the database too long, at most once a minute per operation", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)

  callLasting("quickRead", 0, slowDatabaseCallMs - 1)
  expect(warn).not.toHaveBeenCalled()

  callLasting("bigDelete", 0, 6450)
  callLasting("bigDelete", 7000, 900)
  callLasting("otherDelete", 8000, slowDatabaseCallMs)
  callLasting("bigDelete", 6450 + slowDatabaseCallReportEveryMs, 300)

  expect(warn.mock.calls.map(([line]) => line)).toEqual([
    "Slow database call: bigDelete took 6450 ms",
    `Slow database call: otherDelete took ${slowDatabaseCallMs} ms`,
    "Slow database call: bigDelete took 300 ms"
  ])
})

it("still reports a slow call that failed", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
  vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(250)

  expect(() =>
    timedDatabaseCall("failingWrite", () => {
      throw new Error("disk full")
    })
  ).toThrow("disk full")

  expect(warn).toHaveBeenCalledWith("Slow database call: failingWrite took 250 ms")
})
