import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { HarnessCapability } from "@codevisor/api"
import { describe, expect, it, vi } from "vitest"

import { harnesses } from "../test-support-stubs.js"
import {
  CAPABILITY_REST_MS,
  InspectionFailure,
  makeCapabilityMemory,
  REMEMBERED_CAPABILITY_LIMIT,
  type CapabilityCheck,
  type CapabilityRequest
} from "./harness-capability-memory.js"

const capability: HarnessCapability = { harness: harnesses[0]!, configOptions: [] }

const failure = (timedOut?: boolean) =>
  new AgentRuntimeError({
    operation: "inspectHarness",
    message: "failed",
    ...(timedOut === undefined ? {} : { timedOut })
  })

const setUp = () => {
  const clock = { time: 0 }
  const memory = makeCapabilityMemory(() => clock.time)
  const inspect = vi.fn(() => Promise.resolve(capability))
  const check = (
    request: Partial<CapabilityRequest> = {},
    overrides: Partial<CapabilityCheck> = {}
  ) =>
    memory.check({
      request: {
        harnessId: "codex",
        accountId: "shared-codex",
        project: "repo",
        configSelections: undefined,
        ...request
      },
      program: "1.0",
      freshness: "recent",
      inspect,
      fingerprint: () => Promise.resolve({ program: "1.0", project: "repo" }),
      ...overrides
    })
  return { clock, memory, inspect, check }
}

describe("capability memory", () => {
  it("answers the same question from memory, in any order of its selections", async () => {
    const { check, inspect } = setUp()

    await check({ configSelections: { model: "gpt-5", effort: "high" } })
    await check({ configSelections: { effort: "high", model: "gpt-5" } })
    expect(inspect).toHaveBeenCalledTimes(1)

    await check({ accountId: "other" })
    await check({ project: "other" })
    await check({ configSelections: { model: "gpt-6" } })
    expect(inspect).toHaveBeenCalledTimes(4)
  })

  it("checks again after a few minutes, but not for a client that only wants what is known", async () => {
    const { check, clock, inspect } = setUp()
    await check()
    clock.time = CAPABILITY_REST_MS

    await check({}, { freshness: "known" })
    expect(inspect).toHaveBeenCalledTimes(1)
    await check()
    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it("starts a harness once for checks at the same time", async () => {
    const { check, inspect } = setUp()

    await Promise.all([check(), check({}, { freshness: "now" }), check()])

    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it("remembers the settings a harness wrote while it was checked", async () => {
    const { check, inspect } = setUp()
    const written = { program: "1.0 rewritten", project: "repo" }
    await check({}, { fingerprint: () => Promise.resolve(written) })

    await check({}, { program: written.program })

    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it("rests a harness that timed out and shows its last known models", async () => {
    const { check, clock, inspect } = setUp()
    await check()
    clock.time = CAPABILITY_REST_MS
    inspect.mockRejectedValueOnce(failure(true))

    await expect(check()).rejects.toMatchObject({ lastKnown: capability })
    await expect(check()).rejects.toMatchObject({ lastKnown: capability })
    await expect(check({}, { freshness: "known" })).resolves.toBe(capability)
    expect(inspect).toHaveBeenCalledTimes(2)

    clock.time += CAPABILITY_REST_MS
    await expect(check()).resolves.toBe(capability)
  })

  it("checks a resting harness when somebody refreshes", async () => {
    const { check, inspect } = setUp()
    await check()
    inspect.mockRejectedValueOnce(failure(true))
    await expect(check({}, { freshness: "now" })).rejects.toBeInstanceOf(InspectionFailure)

    await expect(check({}, { freshness: "now" })).resolves.toBe(capability)
  })

  it.each([
    ["without known models", true],
    ["for another reason", false]
  ])("checks a harness that failed %s again, but not on a switch", async (_case, timedOut) => {
    const { check, clock, inspect } = setUp()
    inspect.mockRejectedValue(failure(timedOut))

    await expect(check()).rejects.toBeInstanceOf(InspectionFailure)
    await expect(check({}, { freshness: "known" })).rejects.toMatchObject({ lastKnown: undefined })
    expect(inspect).toHaveBeenCalledTimes(1)
    await expect(check()).rejects.toBeInstanceOf(InspectionFailure)
    expect(inspect).toHaveBeenCalledTimes(2)

    clock.time = CAPABILITY_REST_MS
    await expect(check({}, { freshness: "known" })).rejects.toBeInstanceOf(InspectionFailure)
    expect(inspect).toHaveBeenCalledTimes(3)
  })

  it("forgets a harness whose account changed, also a check under way", async () => {
    const { check, inspect, memory } = setUp()
    const old = Promise.withResolvers<HarnessCapability>()
    inspect.mockReturnValueOnce(old.promise)
    const early = check()
    memory.forget("codex")

    await check()
    old.resolve({ ...capability, supportsGoals: false })
    await early
    await expect(check()).resolves.toBe(capability)
    expect(inspect).toHaveBeenCalledTimes(2)

    memory.forget("claude-code")
    await check()
    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it("forgets what was asked longest ago past its limit", async () => {
    const { check, inspect } = setUp()
    for (let index = 0; index <= REMEMBERED_CAPABILITY_LIMIT; index += 1) {
      await check({ project: `repo-${index}` })
    }
    inspect.mockClear()

    await check({ project: "repo-1" })
    expect(inspect).not.toHaveBeenCalled()
    await check({ project: "repo-0" })
    expect(inspect).toHaveBeenCalledTimes(1)
  })
})
