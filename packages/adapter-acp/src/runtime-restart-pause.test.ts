import { AgentRuntimeError, type AgentSessionHandle } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { AcpConnector } from "./connection.js"
import { makeAcpAgentRuntime, makeConnector, run } from "./test-support.js"

const runtimeWithHandle = (sessionId: string, handle: AgentSessionHandle) =>
  makeAcpAgentRuntime({
    env: { PATH: "/bin" },
    executableExists: () => true,
    locateExecutable: (name) => `/bin/${name}`,
    providers: {
      claude: {
        createSession: () => Effect.succeed({ handle, metadata: { configOptions: [], sessionId } }),
        id: "claude" as const,
        loadSession: () => Effect.die("unused"),
        readiness: () => ({ state: "ready" }) as const
      }
    }
  })

describe("pausing a session for a restart", () => {
  it("pauses for a restart through the handle's own pause and retires it", async () => {
    const sessionId = "restart-pause"
    let closeCount = 0
    let cancelCount = 0
    const handle = {
      cancel: Effect.sync(() => {
        cancelCount += 1
        return { runtimeState: "reusable" as const }
      }),
      pauseForRestart: Effect.succeed({
        runtimeState: "retire" as const,
        resumesInterruptedTurn: true
      }),
      close: Effect.sync(() => {
        closeCount += 1
      }),
      prompt: () => Effect.succeed({ stopReason: "end_turn" }),
      setConfigOption: () => Effect.succeed([]),
      setMode: () => Effect.void
    }
    const runtime = runtimeWithHandle(sessionId, handle)
    await run(runtime.createAgentSession("claude-code", "/tmp/project", () => undefined))

    expect(await run(runtime.pauseForRestart!(sessionId))).toEqual({
      runtimeState: "retire",
      resumesInterruptedTurn: true
    })
    expect([cancelCount, closeCount]).toEqual([0, 1])
    expect(runtime.loadedAgentSessionIds()).not.toContain(sessionId)
  })

  it("cancels the turn when a handle has no restart pause", async () => {
    const sessionId = "restart-pause-fallback"
    const handle = {
      cancel: Effect.succeed({ runtimeState: "reusable" as const }),
      close: Effect.void,
      prompt: () => Effect.succeed({ stopReason: "end_turn" }),
      setConfigOption: () => Effect.succeed([]),
      setMode: () => Effect.void
    }
    const runtime = runtimeWithHandle(sessionId, handle)
    await run(runtime.createAgentSession("claude-code", "/tmp/project", () => undefined))

    expect(await run(runtime.pauseForRestart!(sessionId))).toEqual({ runtimeState: "reusable" })
    expect(runtime.loadedAgentSessionIds()).toContain(sessionId)
  })
})

const hangingHandle = (readsStop: boolean) => {
  const ended = Promise.withResolvers<never>()
  ended.promise.catch(() => undefined)
  const hangs = Effect.promise(() => ended.promise)
  const kill = vi.fn(() => ended.reject(new Error("The program ended")))
  return {
    cancel: readsStop ? Effect.succeed({ runtimeState: "reusable" as const }) : hangs,
    close: hangs,
    kill,
    prompt: () => hangs,
    setConfigOption: () => Effect.succeed([]),
    setMode: () => Effect.void
  }
}

const frozenConnection = (canLoadSession: boolean) => {
  const fake = makeConnector()
  const { promise: answer, reject } = Promise.withResolvers<never>()
  const asked = Promise.withResolvers<void>()
  answer.catch(() => undefined)
  const kill = vi.fn(() => reject(new AgentRuntimeError({ message: "gone", operation: "prompt" })))
  const connector: AcpConnector = {
    connect: (request, emit) =>
      fake.connect(request, emit).pipe(
        Effect.map((connection) =>
          Object.assign(connection, {
            canLoadSession,
            kill,
            prompt: () =>
              Effect.tryPromise({
                try: () => {
                  asked.resolve()
                  return answer
                },
                catch: () => new AgentRuntimeError({ message: "gone", operation: "prompt" })
              })
          })
        )
      )
  }
  const runtime = makeAcpAgentRuntime({
    connector,
    env: { PATH: "/bin" },
    executableExists: () => true,
    locateExecutable: (name) => `/bin/${name}`
  })
  return { asked: asked.promise, kill, runtime }
}

describe("stopping an agent that hangs", () => {
  afterEach(() => void vi.useRealTimers())

  const stops = {
    "Stop in the chat": { patience: 10_000, act: "cancel", options: {} },
    "the pause of an open question": {
      patience: 2_000,
      act: "cancel",
      options: { forRestart: true }
    },
    "the pause of a turn": { patience: 2_000, act: "pauseForRestart", options: {} }
  } as const

  it.each(Object.entries(stops))(
    "%s ends it by force",
    async (_name, { patience, act, options }) => {
      vi.useFakeTimers()
      const handle = hangingHandle(false)
      const runtime = runtimeWithHandle("frozen", handle)
      await run(runtime.createAgentSession("claude-code", "/tmp/project", () => undefined))

      const stopped = run(runtime[act]!("frozen", options))
      await vi.advanceTimersByTimeAsync(patience - 1)
      expect(handle.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)

      await expect(stopped).resolves.toEqual({ runtimeState: "retire" })
      expect(runtime.loadedAgentSessionIds()).not.toContain("frozen")
    }
  )

  it.each([
    [10_000, {}],
    [2_000, { forRestart: true }]
  ])("closing it takes %i ms at most", async (patience, options) => {
    vi.useFakeTimers()
    const handle = hangingHandle(true)
    const runtime = runtimeWithHandle("frozen", handle)
    await run(runtime.createAgentSession("claude-code", "/tmp/project", () => undefined))

    const closed = run(runtime.closeAgentSession("frozen", options))
    await vi.advanceTimersByTimeAsync(patience)

    await expect(closed).resolves.toBeUndefined()
    expect(handle.kill).toHaveBeenCalledOnce()
    expect(runtime.loadedAgentSessionIds()).not.toContain("frozen")
  })

  it("leaves one alone that stops in time", async () => {
    vi.useFakeTimers()
    const handle = { ...hangingHandle(true), close: Effect.void }
    const runtime = runtimeWithHandle("healthy", handle)
    await run(runtime.createAgentSession("claude-code", "/tmp/project", () => undefined))

    await expect(run(runtime.cancel("healthy"))).resolves.toEqual({ runtimeState: "reusable" })
    await run(runtime.closeAgentSession("healthy"))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(handle.kill).not.toHaveBeenCalled()
  })

  it("ends an ACP agent that never answers its stopped prompt", async () => {
    const { asked, kill, runtime } = frozenConnection(true)
    const chat = await run(runtime.createAgentSession("gemini", "/tmp/project", () => undefined))
    const prompted = run(runtime.prompt(chat, "hello"))
    await asked
    vi.useFakeTimers()

    const stopped = run(runtime.cancel(chat))
    await vi.advanceTimersByTimeAsync(10_000)

    await expect(stopped).resolves.toEqual({ runtimeState: "retire" })
    await expect(prompted).resolves.toEqual({ stopReason: "cancelled" })
    expect(kill).toHaveBeenCalledOnce()
  })

  it("doesn't wait for an ACP agent that could not load the chat again", async () => {
    const { asked, kill, runtime } = frozenConnection(false)
    const chat = await run(runtime.createAgentSession("gemini", "/tmp/project", () => undefined))
    void run(runtime.prompt(chat, "hello")).catch(() => undefined)
    await asked

    await expect(run(runtime.cancel(chat))).resolves.toEqual({ runtimeState: "reusable" })
    expect(kill).not.toHaveBeenCalled()
  })
})
