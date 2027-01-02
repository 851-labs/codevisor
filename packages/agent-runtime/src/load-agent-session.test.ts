import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { makeAgentRuntime } from "./index.js"
import type {
  AgentProvider,
  AgentSessionHandle,
  HarnessAccountContext,
  RuntimeEmit,
  RuntimeEvent
} from "./types.js"

const handleThatExits = (closed: Array<string>, name: string) => {
  let exited = false
  const handle: AgentSessionHandle = {
    cancel: Effect.succeed({ runtimeState: "reusable" }),
    close: Effect.sync(() => {
      closed.push(name)
    }),
    exited: () => exited,
    prompt: () => Effect.succeed({ stopReason: "end_turn" }),
    setConfigOption: () => Effect.succeed([]),
    setMode: () => Effect.void
  }
  return { handle, exit: () => (exited = true) }
}

describe("loadAgentSession", () => {
  it("replaces a loaded session whose harness process exited, and keeps a live one", async () => {
    const closed: Array<string> = []
    const handles = [handleThatExits(closed, "first"), handleThatExits(closed, "second")]
    let loads = 0
    const provider: AgentProvider = {
      id: "claude",
      readiness: () => ({ state: "ready" }),
      createSession: () => Effect.die("unused"),
      loadSession: (_definition, sessionId) =>
        Effect.sync(() => ({ handle: handles[loads++]!.handle, sessionId }))
    }
    const runtime = makeAgentRuntime({ env: { PATH: "/bin" }, providers: { claude: provider } })
    const load = () =>
      Effect.runPromise(runtime.loadAgentSession("claude-code", "agent-1", "/tmp/exits", () => {}))

    await load()
    await load()
    expect(loads).toBe(1)

    handles[0]!.exit()
    await load()

    expect(loads).toBe(2)
    expect(closed).toEqual(["first"])
  })

  it("keeps the chosen mode when an exited harness process is replaced", async () => {
    const modes = {
      availableModes: [
        { id: "read-only", name: "Read-only" },
        { id: "full-access", name: "Full access" }
      ],
      currentModeId: "full-access"
    }
    const applied: Array<string> = []
    const processes = [handleThatExits([], "first"), handleThatExits([], "second")]
    let loads = 0
    const provider: AgentProvider = {
      id: "claude",
      readiness: () => ({ state: "ready" }),
      createSession: () => Effect.die("unused"),
      loadSession: (_definition, sessionId, _cwd, emit) =>
        Effect.sync(() => {
          const number = ++loads
          const setMode = (modeId: string) =>
            Effect.promise(async () => {
              applied.push(`${number} ${modeId}`)
              await emit({ kind: "session.updated", payload: { modeId }, subjectId: sessionId })
            })
          return {
            handle: { ...processes[number - 1]!.handle, setMode },
            sessionId,
            metadata: { configOptions: [], sessionId, modes }
          }
        })
    }
    const runtime = makeAgentRuntime({ env: { PATH: "/bin" }, providers: { claude: provider } })
    const load = () =>
      Effect.runPromise(runtime.loadAgentSession("claude-code", "agent-1", "/tmp/modes", () => {}))

    await load()
    await Effect.runPromise(runtime.setMode("agent-1", "read-only"))
    processes[0]!.exit()
    const replaced = await load()

    expect(applied).toEqual(["1 read-only", "2 read-only"])
    expect(replaced.modes?.currentModeId).toBe("read-only")
  })

  it("runs a loaded session on one account, names it on usage-limit stops, and moves it when the account changes", async () => {
    const closed: Array<string> = []
    const emits: Array<RuntimeEmit> = []
    const handles = [handleThatExits(closed, "personal"), handleThatExits(closed, "work")]
    const provider: AgentProvider = {
      id: "claude",
      readiness: () => ({ state: "ready" }),
      createSession: () => Effect.die("unused"),
      loadSession: (_definition, sessionId, _cwd, emit) =>
        Effect.sync(() => {
          emits.push(emit)
          return { handle: handles[emits.length - 1]!.handle, sessionId }
        })
    }
    const runtime = makeAgentRuntime({ env: { PATH: "/bin" }, providers: { claude: provider } })
    const received: Array<RuntimeEvent> = []
    const load = (accountId: string) =>
      Effect.runPromise(
        runtime.loadAgentSession(
          "claude-code",
          "agent-1",
          "/tmp/accounts",
          (event) => {
            received.push(event)
          },
          account(accountId)
        )
      )

    await load("personal")
    await emits[0]!(usageLimitStop)
    await emits[0]!({ ...usageLimitStop, payload: { turnState: "ended", stopReason: "end_turn" } })

    expect(runtime.loadedAgentSessions()).toEqual([
      {
        sessionId: "agent-1",
        harnessId: "claude-code",
        harnessAccountId: "personal",
        resumable: true
      }
    ])
    expect(received.map((event) => event.payload)).toEqual([
      { ...usageLimitPayload, stoppedOnAccountId: "personal" },
      { turnState: "ended", stopReason: "end_turn" }
    ])

    await load("work")

    expect(closed).toEqual(["personal"])
    expect(runtime.loadedAgentSessions()).toMatchObject([{ harnessAccountId: "work" }])
  })

  it("keeps a turn that starts while the session still loads, but not what was replayed before it", async () => {
    let emitLater: RuntimeEmit | undefined
    const provider: AgentProvider = {
      id: "claude",
      readiness: () => ({ state: "ready" }),
      createSession: () => Effect.die("unused"),
      loadSession: (_definition, sessionId, _cwd, emit) =>
        Effect.promise(async () => {
          emitLater = emit
          for (const event of [text("replayed"), turn("started"), text("first")]) await emit(event)
          return { handle: handleThatExits([], "only").handle, sessionId }
        })
    }
    const runtime = makeAgentRuntime({ env: { PATH: "/bin" }, providers: { claude: provider } })
    const received: Array<unknown> = []
    await Effect.runPromise(
      runtime.loadAgentSession("claude-code", "agent-1", "/tmp/early", ({ payload }) => {
        received.push(payload)
      })
    )
    await emitLater?.(text("second"))
    await emitLater?.(turn("ended"))

    expect(received).toEqual([
      { turnState: "started" },
      { text: "first" },
      { text: "second" },
      { turnState: "ended" }
    ])
  })
})

const turn = (turnState: string): RuntimeEvent => ({
  kind: "session.updated",
  subjectId: "agent-1",
  payload: { turnState }
})

const text = (said: string): RuntimeEvent => ({
  kind: "session.output",
  subjectId: "agent-1",
  payload: { text: said }
})

const account = (id: string): HarnessAccountContext => ({ id, profileKind: "managed" })

const usageLimitPayload = {
  turnState: "ended",
  stopReason: "end_turn",
  stopKind: "usageLimit",
  stopDetail: "You've hit your limit"
}

const usageLimitStop: RuntimeEvent = {
  kind: "session.updated",
  subjectId: "agent-1",
  payload: usageLimitPayload
}
