import { AgentRuntimeError } from "@codevisor/agent-runtime"
import type { HarnessCapability } from "@codevisor/api"
import { describe, expect, it, vi } from "vitest"

import { harnesses } from "../test-support-stubs.js"
import {
  inspectionTimedOut,
  makeCapabilityMemory,
  REMEMBERED_CAPABILITY_LIMIT,
  TIMED_OUT_INSPECTION_REST_MS,
  type CapabilityRequest
} from "./harness-capability-memory.js"

const capability: HarnessCapability = { harness: harnesses[0]!, configOptions: [] }

const request = (overrides: Partial<CapabilityRequest> = {}): CapabilityRequest => ({
  harnessId: "codex",
  accountId: "shared-codex",
  cwd: "/repo",
  configSelections: undefined,
  ...overrides
})

const failure = (timedOut?: boolean) =>
  new AgentRuntimeError({
    operation: "inspectHarness",
    message: "failed",
    ...(timedOut === undefined ? {} : { timedOut })
  })

describe("capability memory", () => {
  it("recalls a capability for the same harness, account, folder and selections", () => {
    const memory = makeCapabilityMemory()
    memory.remember(request({ configSelections: { model: "gpt-5", effort: "high" } }), capability)

    expect(memory.recall(request({ configSelections: { effort: "high", model: "gpt-5" } }))).toBe(
      capability
    )
    expect(memory.recall(request({ accountId: "other-account" }))).toBeUndefined()
    expect(memory.recall(request({ cwd: "/other-repo" }))).toBeUndefined()
  })

  it("forgets the least recently checked folders past its limit", () => {
    const memory = makeCapabilityMemory()
    memory.remember(request({ cwd: "/repo-0" }), capability)
    for (let index = 1; index <= REMEMBERED_CAPABILITY_LIMIT; index += 1) {
      memory.remember(request({ cwd: `/repo-${index}` }), capability)
    }

    expect(memory.recall(request({ cwd: "/repo-0" }))).toBeUndefined()
    expect(memory.recall(request({ cwd: "/repo-1" }))).toBe(capability)
  })

  it("starts a harness once for checks that ask the same at the same time", async () => {
    const memory = makeCapabilityMemory()
    const answer = Promise.withResolvers<HarnessCapability>()
    const inspect = vi.fn(() => answer.promise)

    const checks = [memory.share(request(), inspect), memory.share(request(), inspect)]
    answer.resolve(capability)

    expect(await Promise.all(checks)).toEqual([capability, capability])
    expect(inspect).toHaveBeenCalledTimes(1)
    await memory.share(request(), inspect)
    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it("rests a harness that timed out while its last known models can be shown", async () => {
    let time = 0
    const memory = makeCapabilityMemory(() => time)
    memory.remember(request(), capability)
    const inspect = vi.fn(() => Promise.reject(failure(true)))

    await expect(memory.share(request(), inspect)).rejects.toThrow("failed")
    await expect(memory.share(request(), inspect)).rejects.toThrow("failed")
    expect(inspect).toHaveBeenCalledTimes(1)

    time = TIMED_OUT_INSPECTION_REST_MS
    await expect(memory.share(request(), () => Promise.resolve(capability))).resolves.toBe(
      capability
    )
    await expect(memory.share(request(), inspect)).rejects.toThrow("failed")
    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["has no known models yet", false, failure(true)],
    ["fails for another reason", true, failure()]
  ])("checks again at once when a harness %s", async (_case, isKnown, cause) => {
    const memory = makeCapabilityMemory()
    if (isKnown) memory.remember(request(), capability)
    const inspect = vi.fn(() => Promise.reject(cause))

    await expect(memory.share(request(), inspect)).rejects.toThrow("failed")
    await expect(memory.share(request(), inspect)).rejects.toThrow("failed")
    expect(inspect).toHaveBeenCalledTimes(2)
  })

  it("treats only inspection timeouts as timed out", () => {
    expect(inspectionTimedOut(failure(true))).toBe(true)
    expect(inspectionTimedOut(failure())).toBe(false)
    expect(inspectionTimedOut(new Error("timed out"))).toBe(false)
  })
})
