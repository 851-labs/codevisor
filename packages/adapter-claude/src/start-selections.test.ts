import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  configUpdates,
  definition,
  FakeQuery,
  initMessage,
  makeProvider,
  RELEASE_MODELS,
  run
} from "./test-support.js"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Claude start selections", () => {
  it("starts the process on the saved selections and reports them before init", async () => {
    const fake = new FakeQuery()
    const created = await run(
      makeProvider(fake).createSession(definition, "/tmp", async () => {}, undefined, undefined, {
        configSelections: { effort: "xhigh", model: "claude-fable-5", speed: "fast" }
      })
    )

    expect(fake.options).toMatchObject({
      model: "claude-fable-5",
      settings: { effortLevel: "xhigh", fastMode: true }
    })
    expect(created.metadata.configOptions).toEqual([
      expect.objectContaining({ currentValue: "claude-fable-5", id: "model" }),
      expect.objectContaining({ currentValue: "xhigh", id: "effort" }),
      expect.objectContaining({ currentValue: "fast", id: "speed" })
    ])
    expect(fake.models).toEqual([])
  })

  it("moves a process started on an older release's Fable id onto the current row, without waiting for it", async () => {
    const fake = new FakeQuery()
    vi.spyOn(fake, "supportedModels").mockResolvedValue(RELEASE_MODELS)
    const setModel = vi.spyOn(fake, "setModel").mockReturnValue(new Promise(() => undefined))
    const created = await run(
      makeProvider(fake).createSession(definition, "/tmp", async () => {}, undefined, undefined, {
        configSelections: { model: "claude-fable-5[1m]" }
      })
    )

    expect(fake.options?.model).toBe("claude-fable-5[1m]")
    expect(setModel.mock.calls).toEqual([["claude-fable-5-1[1m]"]])
    expect(created.metadata.configOptions).toContainEqual(
      expect.objectContaining({ currentValue: "claude-fable-5-1[1m]", id: "model" })
    )
  })

  it("starts later sessions directly on the listed row for an older saved id", async () => {
    const first = new FakeQuery()
    const second = new FakeQuery()
    vi.spyOn(first, "supportedModels").mockResolvedValue(RELEASE_MODELS)
    vi.spyOn(second, "supportedModels").mockResolvedValue(RELEASE_MODELS)
    first.successors.push(second)
    const provider = makeProvider(first)
    await run(provider.createSession(definition, "/tmp", async () => {}))

    await run(
      provider.createSession(definition, "/tmp", async () => {}, undefined, undefined, {
        configSelections: { model: "claude-fable-5[1m]" }
      })
    )

    expect(second.options?.model).toBe("claude-fable-5-1[1m]")
    expect(second.models).toEqual([])
  })

  it("reports a CLI that starts on another model than it was given as a fallback", async () => {
    const fake = new FakeQuery()
    const events: Array<RuntimeEvent> = []
    await run(
      makeProvider(fake).createSession(
        definition,
        "/tmp",
        async (event) => {
          events.push(event)
        },
        undefined,
        undefined,
        { configSelections: { model: "claude-fable-5" } }
      )
    )
    fake.push(initMessage("sdk-session-1", "claude-opus-4-8"))
    await fake.drain()

    expect(events.map((event) => event.payload)).toContainEqual({
      modelFallback: {
        category: null,
        fallbackModel: "claude-opus-4-8",
        originalModel: "claude-fable-5"
      }
    })
    expect(configUpdates(events).at(-1)).toMatchObject({
      configId: "model",
      value: "claude-opus-4-8"
    })
  })
})
