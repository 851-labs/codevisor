import { expect, it } from "vitest"

import { cpuSecondsIn, simulatorSettled } from "./ios-simulator-load.ts"

const never = new AbortController().signal

const measuring = (readings: ReadonlyArray<number>) => {
  let taken = 0
  return {
    measure: () => {
      const seconds = readings[Math.min(taken, readings.length - 1)] ?? 0
      taken += 1
      return new Map([["1", seconds]])
    },
    taken: () => taken
  }
}

it("adds up only the processes of the simulator it was asked about", () => {
  const processes = `
    10     1   0:01.00 launchd_sim /Devices/ONE/data/launchd_bootstrap.plist
    11    10   1:02.50 /System/assetsd
    12    10   0:00.50 /System/SpringBoard
    20     1   0:01.00 launchd_sim /Devices/TWO/data/launchd_bootstrap.plist
    21    20   9:00.00 /System/assetsd`

  expect([...cpuSecondsIn(processes, "ONE")]).toEqual([
    ["11", 62.5],
    ["12", 0.5]
  ])
  expect(cpuSecondsIn(processes, "GONE").size).toBe(0)
})

it("waits until the simulator was quiet twice in a row", async () => {
  const load = measuring([0, 50, 50, 100, 100, 100])

  await simulatorSettled({ measure: load.measure, signal: never, pauseMilliseconds: 5 })

  expect(load.taken()).toBe(6)
})

it("stops waiting for one that never gets quiet, and when the start is stopped", async () => {
  let seconds = 0
  const measure = () => new Map([["1", (seconds += 1000)]])
  await simulatorSettled({
    measure,
    signal: never,
    pauseMilliseconds: 5,
    longestMilliseconds: 30
  })
  await simulatorSettled({ measure, signal: AbortSignal.abort() })
})
