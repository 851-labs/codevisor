import { afterEach, expect, it, vi } from "vitest"

import { branchSync } from "./branch-sync.js"

afterEach(() => {
  vi.useRealTimers()
})

it("syncs branch changes throughout a long turn and stops checking when the last chat ends", async () => {
  vi.useFakeTimers()
  let branch = "first"
  const branches: Array<string> = []
  const sync = branchSync({
    currentBranch: async () => branch,
    save: async (current) => {
      branches.push(current)
    },
    log: vi.fn()
  })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(branches).toEqual([])
  sync.activity(true)
  await vi.advanceTimersByTimeAsync(8_000)
  sync.activity(true)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(branches).toEqual(["first"])
  await vi.advanceTimersByTimeAsync(20_000)
  branch = "edited"
  await vi.advanceTimersByTimeAsync(10_000)
  expect(branches).toEqual(["first", "edited"])
  branch = "finished"
  sync.activity(false)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(branches).toEqual(["first", "edited", "finished"])
  expect(vi.getTimerCount()).toBe(0)
})

it("retries the final branch after a pending update", async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<void>()
  const save = vi
    .fn<() => Promise<void>>()
    .mockImplementationOnce(() => first.promise)
    .mockRejectedValueOnce(new Error("busy"))
    .mockResolvedValue(undefined)
  let branch = "original"
  const log = vi.fn()
  const sync = branchSync({ currentBranch: async () => branch, save, log })
  sync.activity(true)
  await vi.advanceTimersByTimeAsync(10_000)
  branch = "final"
  sync.activity(false)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(save).toHaveBeenCalledTimes(1)
  first.resolve()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(log).toHaveBeenCalledWith(expect.stringContaining("busy"))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(save).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it("doesn't ask Cloud to save after the runner shuts down during a branch lookup", async () => {
  vi.useFakeTimers()
  const scanning = Promise.withResolvers<string>()
  const save = vi.fn()
  const sync = branchSync({ currentBranch: () => scanning.promise, save, log: vi.fn() })
  sync.activity(true)
  await vi.advanceTimersByTimeAsync(10_000)
  sync.close()
  scanning.resolve("outdated")
  await vi.runAllTimersAsync()
  expect(save).not.toHaveBeenCalled()
})
