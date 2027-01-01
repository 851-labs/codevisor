import type { SessionConfigOption, SessionModeState } from "@codevisor/api"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { makeAgentRuntime } from "./index.js"
import type { AgentProvider, AgentSessionHandle, CreateSessionOptions } from "./types.js"

const modes: SessionModeState = {
  currentModeId: "full",
  availableModes: [
    { id: "look", name: "Read-only", canonicalId: "readOnly" },
    { id: "full", name: "Full access", canonicalId: "fullAccess" }
  ]
}

const modeOption: SessionConfigOption = {
  id: "mode",
  name: "Mode",
  currentValue: "build",
  options: [
    { value: "build", name: "Build" },
    { value: "review", name: "Review" }
  ]
}

interface Harness {
  readonly modes?: SessionModeState
  readonly configOptions?: ReadonlyArray<SessionConfigOption>
  readonly refuses?: boolean
}

const sink = () => undefined

const startOn = (harness: Harness) => {
  const calls: Array<string> = []
  const resumedIn: Array<string | undefined> = []
  const metadata = { configOptions: harness.configOptions ?? [], sessionId: "agent-1" }
  const session = { ...metadata, ...(harness.modes && { modes: harness.modes }) }
  const handle: AgentSessionHandle = {
    cancel: Effect.succeed({ runtimeState: "reusable" }),
    close: Effect.sync(() => void calls.push("close")),
    prompt: () => Effect.succeed({ stopReason: "end_turn" }),
    setConfigOption: (id, value) =>
      Effect.sync(() => {
        calls.push(`${id} ${value}`)
        return []
      }),
    setMode: (modeId) =>
      Effect.sync(() => {
        if (harness.refuses === true) throw new Error("not allowed here")
        calls.push(`mode ${modeId}`)
      })
  }
  const provider: AgentProvider = {
    id: "claude",
    readiness: () => ({ state: "ready" }),
    createSession: () => Effect.succeed({ handle, metadata: session }),
    loadSession: (_definition, sessionId, _cwd, _emit, _account, _gateway, options) =>
      Effect.sync(() => {
        resumedIn.push(options?.resumeInterruptedTurn?.modeId)
        return { handle, sessionId, metadata: session }
      })
  }
  const runtime = makeAgentRuntime({ env: { PATH: "/bin" }, providers: { claude: provider } })
  return {
    calls,
    resumedIn,
    loaded: runtime.loadedAgentSessionIds,
    create: (options: CreateSessionOptions) =>
      Effect.runPromise(
        runtime.createAgentSession("claude-code", "/tmp", sink, undefined, undefined, options)
      ),
    load: (options: CreateSessionOptions) =>
      Effect.runPromise(
        runtime.loadAgentSession(
          "claude-code",
          "agent-1",
          "/tmp",
          sink,
          undefined,
          undefined,
          options
        )
      )
  }
}

describe("starting an agent in the chosen mode", () => {
  it("applies it to a new and to a loaded session, and reports it", async () => {
    const created = startOn({ modes })
    await created.create({ configSelections: { mode: "look" } })
    const loaded = startOn({ modes })
    const metadata = await loaded.load({ configSelections: { mode: "look" } })

    expect(created.calls).toEqual(["mode look"])
    expect(loaded.calls).toEqual(["mode look"])
    expect(metadata.modes?.currentModeId).toBe("look")
  })

  it("applies it through the option of a harness that has its modes there", async () => {
    const { calls, load } = startOn({ configOptions: [modeOption] })

    await load({ configSelections: { mode: "review" } })

    expect(calls).toEqual(["mode review"])
  })

  it("resumes an interrupted turn in it", async () => {
    const { resumedIn, load } = startOn({ modes })

    await load({
      configSelections: { mode: "look" },
      resumeInterruptedTurn: { notice: "", stoppedTasks: [], modeId: "full" }
    })

    expect(resumedIn).toEqual(["look"])
  })

  it.each([
    { why: "no longer offers it", harness: { modes }, mode: "retired", words: "“retired”" },
    {
      why: "refuses it",
      harness: { modes, refuses: true },
      mode: "look",
      words: "not allowed here"
    },
    { why: "has no modes", harness: {}, mode: "look", words: "“look”" }
  ])("closes the session and says so when the harness $why", async ({ harness, mode, words }) => {
    const { calls, loaded, create, load } = startOn(harness)
    const unavailable = { modeUnavailable: true, message: expect.stringContaining(words) }

    await expect(create({ configSelections: { mode } })).rejects.toMatchObject(unavailable)
    await expect(load({ configSelections: { mode } })).rejects.toMatchObject(unavailable)

    expect(calls).toEqual(["close", "close"])
    expect(loaded()).toEqual([])
  })
})
