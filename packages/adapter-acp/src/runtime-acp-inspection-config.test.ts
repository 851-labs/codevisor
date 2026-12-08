import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { makeAcpAgentRuntime, makeConnector, run } from "./test-support.js"

describe("@codevisor/agent-runtime inspection configuration", () => {
  it("deletes the inspection session from a harness that can delete sessions", async () => {
    const connector = makeConnector()
    const runtime = makeAcpAgentRuntime({
      connector,
      env: { PATH: "/bin" },
      executableExists: (name) => name === "gemini",
      locateExecutable: (name) => `/bin/${name}`
    })

    await run(runtime.inspectHarness("gemini", "/tmp/deletes-sessions"))
    await run(runtime.inspectHarness("gemini", "/tmp/project"))

    const [deletes, keeps] = connector.connections
    expect(deletes?.deleted).toEqual(["agent-gemini-1"])
    expect(deletes?.closeCount).toBe(1)
    expect(keeps?.deleted).toEqual([])
    expect(keeps?.closeCount).toBe(1)
  })

  it("reports selections that are unoffered or rejected instead of dropping them", async () => {
    let closeCount = 0
    const applied: Array<readonly [string, string]> = []
    const configOptions = [
      {
        category: "model",
        currentValue: "default",
        id: "model",
        name: "Model",
        options: [
          {
            group: "recommended",
            name: "Recommended",
            options: [
              { name: "Default", value: "default" },
              { name: "Pro", value: "pro" }
            ]
          }
        ]
      },
      {
        category: "thought_level",
        currentValue: "low",
        id: "reasoning",
        name: "Reasoning",
        options: [
          { name: "Low", value: "low" },
          { name: "High", value: "high" }
        ]
      }
    ]
    const handle = {
      cancel: Effect.succeed({ runtimeState: "reusable" as const }),
      close: Effect.sync(() => {
        closeCount += 1
      }),
      prompt: () => Effect.succeed({ stopReason: "end_turn" }),
      setConfigOption: (configId: string, value: string) => {
        applied.push([configId, value])
        return Effect.die("selection rejected")
      },
      setMode: () => Effect.void
    }
    const custom = {
      createSession: () =>
        Effect.succeed({
          handle,
          metadata: { configOptions, sessionId: "inspection" }
        }),
      id: "claude" as const,
      loadSession: () => Effect.die("unused"),
      readiness: () => ({ state: "ready" }) as const
    }
    const runtime = makeAcpAgentRuntime({
      env: { PATH: "/bin" },
      executableExists: () => true,
      locateExecutable: (name) => `/bin/${name}`,
      providers: { claude: custom }
    })

    const inspected = await run(
      runtime.inspectHarness("claude-code", "/tmp/project", undefined, {
        reasoning: "low",
        model: "pro",
        missing: "value"
      })
    )

    expect(applied).toEqual([["model", "pro"]])
    expect(inspected.configOptions).toEqual(configOptions)
    expect(inspected.unappliedConfigSelections).toEqual({ missing: "value", model: "pro" })
    expect(closeCount).toBe(1)
  })

  it("applies a drifted requested id under the provider's reconciliation", async () => {
    const applied: Array<readonly [string, string]> = []
    const handle = {
      cancel: Effect.succeed({ runtimeState: "reusable" as const }),
      close: Effect.void,
      prompt: () => Effect.succeed({ stopReason: "end_turn" }),
      setConfigOption: (configId: string, value: string) =>
        Effect.sync(() => {
          applied.push([configId, value])
          return [fableModelOption(value)]
        }),
      setMode: () => Effect.void
    }
    const custom = {
      createSession: () =>
        Effect.succeed({
          handle,
          metadata: { configOptions: [fableModelOption("")], sessionId: "i" }
        }),
      id: "claude" as const,
      loadSession: () => Effect.die("unused"),
      readiness: () => ({ state: "ready" }) as const,
      reconcileConfigValue: (_option: unknown, value: string) =>
        value === "claude-fable-5[1m]" ? "claude-fable-5-1[1m]" : undefined
    }
    const runtime = makeAcpAgentRuntime({
      env: { PATH: "/bin" },
      executableExists: () => true,
      locateExecutable: (name) => `/bin/${name}`,
      providers: { claude: custom }
    })

    const inspected = await run(
      runtime.inspectHarness("claude-code", "/tmp/project", undefined, {
        model: "claude-fable-5[1m]"
      })
    )

    expect(applied).toEqual([["model", "claude-fable-5-1[1m]"]])
    expect(inspected.configOptions[0]?.currentValue).toBe("claude-fable-5-1[1m]")
    expect(inspected.unappliedConfigSelections).toBeUndefined()
  })

  it("routes saved-value reconciliation to the harness's provider", async () => {
    const option = {
      category: "model",
      currentValue: "default",
      id: "model",
      name: "Model",
      options: [
        { name: "Default", value: "default" },
        { name: "Pro", value: "pro" }
      ]
    }
    const custom = {
      createSession: () => Effect.die("unused"),
      id: "claude" as const,
      loadSession: () => Effect.die("unused"),
      readiness: () => ({ state: "ready" }) as const,
      reconcileConfigValue: (candidate: { readonly id: string }, value: string) =>
        candidate.id === "model" && value === "pro-legacy" ? "pro" : undefined
    }
    const runtime = makeAcpAgentRuntime({
      env: { PATH: "/bin" },
      executableExists: () => true,
      locateExecutable: (name) => `/bin/${name}`,
      providers: { claude: custom }
    })

    const place = (harnessId: string, value: string) =>
      run(runtime.placeConfigValue(harnessId, option, value))
    await expect(place("claude-code", "pro-legacy")).resolves.toBe("pro")
    await expect(place("claude-code", "gone")).resolves.toBeUndefined()
    await expect(place("codex", "pro-legacy")).resolves.toBeUndefined()
    await expect(place("not-a-harness", "pro-legacy")).resolves.toBeUndefined()
  })
})

const fableModelOption = (currentValue: string) => ({
  category: "model",
  currentValue,
  id: "model",
  name: "Model",
  options: [
    { name: "Sonnet", value: "sonnet" },
    { name: "Fable", value: "claude-fable-5-1[1m]" }
  ]
})
