import { afterEach, expect, it, vi } from "vitest"

import { workCheckpoints } from "./work-checkpoints.js"

afterEach(() => {
  vi.useRealTimers()
})

it("saves changes throughout a long turn and stops checking when the last chat ends", async () => {
  vi.useFakeTimers()
  let tree = "first"
  const copies: Array<string> = []
  const checkpoints = workCheckpoints({
    version: async () => tree,
    save: async () => {
      copies.push(tree)
    },
    log: vi.fn()
  })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(copies).toEqual([])
  checkpoints.activity(true)
  await vi.advanceTimersByTimeAsync(8_000)
  checkpoints.activity(true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(copies).toEqual(["first"])
  await vi.advanceTimersByTimeAsync(20_000)
  tree = "edited"
  await vi.advanceTimersByTimeAsync(10_000)
  expect(copies).toEqual(["first", "edited"])
  tree = "finished"
  checkpoints.activity(false)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(copies).toEqual(["first", "edited", "finished"])
  expect(vi.getTimerCount()).toBe(0)
})

it("serializes the final copy behind an in-flight save and retries a refused checkpoint", async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<void>()
  const save = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(() => first.promise)
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue(undefined)
  let tree = "original"
  const log = vi.fn()
  const checkpoints = workCheckpoints({ version: async () => tree, save, log })
  checkpoints.activity(true)
  await vi.advanceTimersByTimeAsync(10_000)
  tree = "final"
  checkpoints.activity(false)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(save).toHaveBeenCalledTimes(1)
  first.resolve()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(log).toHaveBeenCalledWith(expect.stringContaining("busy"))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(save).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it("doesn't ask Cloud to save after the runner shuts down during a scan", async () => {
  vi.useFakeTimers()
  const scanning = Promise.withResolvers<string>()
  const save = vi.fn()
  const checkpoints = workCheckpoints({ version: () => scanning.promise, save, log: vi.fn() })
  checkpoints.activity(true)
  await vi.advanceTimersByTimeAsync(10_000)
  checkpoints.close()
  scanning.resolve("outdated")
  await vi.runAllTimersAsync()
  expect(save).not.toHaveBeenCalled()
})
