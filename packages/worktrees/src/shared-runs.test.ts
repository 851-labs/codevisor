import { expect, it, vi } from "vitest"

import { shareRuns } from "./shared-runs.js"

it("keeps one run going and lets everyone else share the next one", async () => {
  const share = shareRuns<string>()
  const first = Promise.withResolvers<string>()
  const second = vi.fn(() => Promise.resolve("second"))
  const third = vi.fn(() => Promise.resolve("third"))

  const running = share("repo", () => first.promise)
  const waiting = share("repo", second)
  const alsoWaiting = share("repo", third)
  expect(await share("other", () => Promise.resolve("elsewhere"))).toBe("elsewhere")
  expect(second).not.toHaveBeenCalled()

  first.resolve("first")
  expect(await Promise.all([running, waiting, alsoWaiting])).toEqual(["first", "second", "second"])
  expect(third).not.toHaveBeenCalled()
  expect(await share("repo", third)).toBe("third")
})

it("runs the waiting work after a failed run", async () => {
  const share = shareRuns<string>()
  const first = Promise.withResolvers<string>()
  const running = share("repo", () => first.promise)
  const waiting = share("repo", () => Promise.resolve("recovered"))

  first.reject(new Error("scan failed"))

  await expect(running).rejects.toThrow("scan failed")
  expect(await waiting).toBe("recovered")
})
