import { Effect } from "effect"
import { expect, it, vi } from "vitest"

import { makeAgentRuntime, withSessions } from "./index.js"
import {
  AgentRuntimeError,
  type AgentProvider,
  type AgentSessionHandle,
  type RuntimeEmit
} from "./types.js"

const run = Effect.runPromise

const makeHandle = (onClose: () => void): AgentSessionHandle => ({
  prompt: () => Effect.succeed({ stopReason: "end_turn" }),
  cancel: Effect.succeed({ runtimeState: "reusable" }),
  setConfigOption: () => Effect.succeed([]),
  setMode: () => Effect.void,
  close: Effect.sync(onClose)
})

it("keeps one logical chat per agent while all five workers are evicted and restored", async ({
  onTestFinished
}) => {
  const agents = ["codex", "claude-code", "gemini", "opencode", "antigravity"]
  const providers = ["codex", "claude", "acp", "opencode", "antigravity"] as const
  const closed = vi.fn()
  const activity = vi.fn()
  const runtime = makeAgentRuntime({
    env: {},
    onSessionActivity: activity,
    providerFactories: providers.map((id) =>
      withSessions(
        () => ({
          id,
          readiness: () => ({ state: "ready" }),
          createSession: (agent) =>
            Effect.succeed({
              metadata: { sessionId: agent.id + "-native", configOptions: [] },
              handle: makeHandle(() => closed(agent.id))
            }),
          loadSession: (agent, sessionId) =>
            Effect.succeed({ sessionId, handle: makeHandle(() => closed(agent.id)) })
        }),
        true,
        { maxIdleSessions: 0 }
      )
    )
  })
  onTestFinished(async () => {
    await runtime.closeAllSessions?.()
  })
  const ids = await Promise.all(
    agents.map((agent) => run(runtime.createAgentSession(agent, "/project", () => {})))
  )
  expect(ids).toEqual(agents.map((agent) => agent + "-native"))
  expect(closed).not.toHaveBeenCalled()
  await Promise.all(ids.map((id) => run(runtime.prompt(id, "first"))))
  expect(closed).toHaveBeenCalledTimes(5)
  expect(runtime.loadedAgentSessionIds().toSorted()).toEqual(ids.toSorted())
  await Promise.all(ids.map((id) => run(runtime.prompt(id, "next"))))
  await runtime.closeAllSessions?.()
  expect(runtime.loadedAgentSessionIds()).toEqual([])
  for (const agent of agents) {
    const actions = activity.mock.calls
      .filter(([, key]) => key.agent === agent)
      .map(([action]) => action)
    expect(actions).toEqual(["start", "prompt", "release", "resume", "prompt", "release", "close"])
  }
  expect(closed).toHaveBeenCalledTimes(10)
})

it("binds rotated credentials and gateway endpoints to new workers without leaking old events", async ({
  onTestFinished
}) => {
  const listeners: RuntimeEmit[] = []
  const closed = vi.fn()
  const provider: AgentProvider = {
    id: "acp",
    readiness: () => ({ state: "ready" }),
    createSession: () => Effect.die("unexpected new chat"),
    loadSession: (_definition, sessionId, _cwd, emit) =>
      Effect.sync(() => {
        listeners.push(emit)
        return { sessionId, handle: makeHandle(closed) }
      })
  }
  const sink = vi.fn()
  const activity = vi.fn()
  const runtime = makeAgentRuntime({
    env: {},
    providerFactories: [withSessions(() => provider, true)],
    onSessionActivity: activity
  })
  onTestFinished(async () => {
    await runtime.closeAllSessions?.()
  })
  const open = (env: Record<string, string>, bearerToken: string, url: string) =>
    run(
      runtime.loadAgentSession(
        "gemini",
        "native",
        "/project",
        sink,
        { id: "same-profile", profileKind: "managed", env },
        { name: "tools", bearerToken, url }
      )
    )
  await open({ KEY: "first-secret", LANG: "en" }, "one-secret", "http://localhost/1")
  await open({ LANG: "en", KEY: "first-secret" }, "one-secret", "http://localhost/1")
  expect(listeners).toHaveLength(1)
  await open({ LANG: "en", KEY: "second-secret" }, "one-secret", "http://localhost/1")
  await open({ LANG: "en", KEY: "second-secret" }, "two-secret", "http://localhost/1")
  await open({ LANG: "en", KEY: "second-secret" }, "two-secret", "http://localhost/2")
  expect(closed).toHaveBeenCalledTimes(3)
  for (const [i, emit] of listeners.entries())
    await emit({ kind: "session.updated", subjectId: "native", payload: { source: i } })
  expect(sink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload: { source: 3 } }))
  expect(JSON.stringify(activity.mock.calls)).not.toMatch(/secret|localhost|same-profile/)
})

it("releases a failed restore and never prompts a worker with the wrong settings", async ({
  onTestFinished
}) => {
  const closed = vi.fn()
  const prompt = vi.fn(() => Effect.succeed({ stopReason: "end_turn" }))
  const metadata = {
    sessionId: "native",
    configOptions: [{ id: "model", name: "Model", currentValue: "large", options: [] }]
  }
  const provider: AgentProvider = {
    id: "acp",
    readiness: () => ({ state: "ready" }),
    createSession: () => Effect.succeed({ metadata, handle: makeHandle(closed) }),
    loadSession: (_definition, sessionId) =>
      Effect.succeed({
        sessionId,
        metadata: {
          ...metadata,
          configOptions: [{ ...metadata.configOptions[0]!, currentValue: "small" }]
        },
        handle: {
          ...makeHandle(closed),
          prompt,
          setConfigOption: () =>
            Effect.fail(
              new AgentRuntimeError({ operation: "setConfigOption", message: "unavailable model" })
            )
        }
      })
  }
  const runtime = makeAgentRuntime({
    env: {},
    providerFactories: [withSessions(() => provider, true, { idleTimeoutMs: 0 })]
  })
  onTestFinished(async () => {
    await runtime.closeAllSessions?.()
  })
  const id = await run(
    runtime.createAgentSession("gemini", "/project", () => {}, undefined, undefined, {
      configSelections: { model: "large" }
    })
  )
  await run(runtime.prompt(id, "first"))
  const result = await run(Effect.flip(runtime.prompt(id, "never dispatch")))
  expect(result).toMatchObject({ operation: "setConfigOption", message: "unavailable model" })
  expect(closed).toHaveBeenCalledTimes(2)
  expect(prompt).not.toHaveBeenCalled()
})
