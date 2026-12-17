import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AgentRuntimeService, RuntimeEvent } from "@codevisor/agent-runtime"
import type { HarnessEvent, Session, Turn, TurnResult } from "@lil-tech/harness-kit"
import { createCodex } from "@lil-tech/harness-kit/codex"
import { Effect } from "effect"
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from "vitest"

vi.mock("@lil-tech/harness-kit/codex", () => ({ createCodex: vi.fn() }))

beforeAll(async () => {
  vi.stubEnv("CODEVISOR_HARNESS_KIT", "prototype")
  try {
    await import("@codevisor/agent-runtime")
  } finally {
    vi.unstubAllEnvs()
  }
})

afterEach(() => vi.resetAllMocks())

const run = Effect.runPromise
const harness = "codex-kit"
const workspace = "/work/a"

const setup = async () => {
  const { makeAgentRuntime } = await import("@codevisor/agent-runtime")
  const { makeHarnessKitProvider } = await import("./index.js")
  const directory = mkdtempSync(join(tmpdir(), "cv-kit-"))
  const runtimes: AgentRuntimeService[] = []
  onTestFinished(async () => {
    for (const runtime of runtimes) {
      for (const id of runtime.loadedAgentSessionIds()) await run(runtime.closeAgentSession(id))
    }
    rmSync(directory, { force: true, recursive: true })
  })

  const boot = (installed = true) => {
    const runtime = makeAgentRuntime({
      env: { HOME: "/home/test" },
      providerFactories: [(environment) => makeHarnessKitProvider(environment, directory)],
      locateExecutable: () => (installed ? "/bin/codex" : undefined)
    })
    runtimes.push(runtime)
    return runtime
  }

  const events: RuntimeEvent[] = []
  const sink = (event: RuntimeEvent) => {
    events.push(event)
  }
  const native = codexTransport()
  return { boot, directory, events, sink, native, runtime: boot() }
}

const codexTransport = () => {
  const prompts: Array<[string, string]> = []
  const closed = vi.fn(async () => {})
  const opened: string[] = []
  const resumed: string[] = []
  const turns: Turn[] = []
  const open = (id: string): Session<"codex"> => ({
    id,
    ref: { agent: "codex", id },
    close: async () => {},
    prompt: (text) => {
      prompts.push([id, text])
      const turn = turns.shift()
      if (turn === undefined) throw new Error("Unexpected prompt")
      return turn
    }
  })

  vi.mocked(createCodex).mockImplementation(() => ({
    agent: "codex",
    prewarm: async () => {},
    close: closed,
    start: async () => {
      const id = "thread-" + String(opened.length)
      opened.push(id)
      return open(id)
    },
    resume: async (ref) => {
      resumed.push(ref.id)
      return open(ref.id)
    }
  }))

  return { prompts, closed, opened, resumed, turns }
}

const reply = (text: string, result?: TurnResult): Turn => ({
  id: "native-turn",
  events: (async function* (): AsyncIterable<HarnessEvent> {
    yield { type: "text.delta", text }
  })(),
  result: Promise.resolve(result ?? { status: "completed", text }),
  cancel: async () => {}
})

const holdingTurn = () => {
  const done = Promise.withResolvers<TurnResult>()
  const steer = vi.fn(async () => "accepted" as const)
  const turn: Turn = {
    id: "native-turn",
    events: (async function* (): AsyncIterable<HarnessEvent> {
      yield { type: "text.delta", text: "before" }
      const result = await done.promise
      if (result.status === "completed") yield { type: "text.delta", text: "after" }
    })(),
    result: done.promise,
    cancel: async () => {
      done.resolve({ status: "cancelled" })
    },
    steer
  }
  return { turn, done, steer }
}

it("keeps a live turn across a client rebind and completes it on the new sink once", async () => {
  const { runtime, native, events, sink } = await setup()
  const started = Promise.withResolvers<void>()
  const first: RuntimeEvent[] = []
  const id = await run(
    runtime.createAgentSession(harness, workspace, (event) => {
      first.push(event)
      if (event.kind === "session.output") started.resolve()
    })
  )

  const { turn, done } = holdingTurn()
  native.turns.push(turn)
  const answer = run(runtime.prompt(id, "once"))
  await started.promise
  await run(runtime.loadAgentSession(harness, id, workspace, sink))
  done.resolve({ status: "completed", text: "beforeafter" })
  await answer

  expect(first.map((event) => event.payload)).toMatchObject([
    { turnState: "started" },
    { content: { text: "before" } }
  ])
  expect(events.map((event) => event.payload)).toMatchObject([
    { content: { text: "after" } },
    { turnState: "ended", stopReason: "end_turn" }
  ])
  expect(native.prompts).toEqual([["thread-0", "once"]])
})

it("keeps the native reference across a worker crash and a runner restart without retrying", async () => {
  const { runtime, native, events, sink, boot } = await setup()
  const id = await run(runtime.createAgentSession(harness, workspace, sink))
  const interrupted = reply("partial", {
    status: "failed",
    error: { code: "transport", message: "Agent disconnected" }
  })
  native.turns.push(reply("first"), interrupted, reply("third"), reply("fourth"))

  await run(runtime.prompt(id, "one"))
  await run(runtime.prompt(id, "two"))
  expect(events.at(-1)).toMatchObject({
    subjectId: id,
    payload: { turnState: "ended", stopKind: "harnessFailed", stopDetail: "Agent disconnected" }
  })
  expect(native.prompts).toEqual([
    ["thread-0", "one"],
    ["thread-0", "two"]
  ])

  await run(runtime.prompt(id, "three"))
  await run(runtime.closeAgentSession(id))
  const next = boot()
  await run(next.loadAgentSession(harness, id, workspace, sink))
  await run(next.prompt(id, "four"))
  expect(native.resumed).toEqual(["thread-0", "thread-0"])
  expect(native.prompts.slice(2)).toEqual([
    ["thread-0", "three"],
    ["thread-0", "four"]
  ])
})

it("cancels only the active turn, allows steering and refuses to replace busy work", async () => {
  const { runtime, native, events } = await setup()
  const seen = Promise.withResolvers<void>()
  const id = await run(
    runtime.createAgentSession(harness, workspace, (event) => {
      events.push(event)
      if (event.kind === "session.output") seen.resolve()
    })
  )
  const { turn, steer } = holdingTurn()
  native.turns.push(turn, reply("next"))
  const first = run(runtime.prompt(id, "long"))
  await seen.promise
  await expect(run(runtime.prompt(id, "interrupt"))).rejects.toThrow("already in progress")
  expect(await run(runtime.steer!(id, "new detail"))).toBe(true)
  expect(steer).toHaveBeenCalledWith("new detail")
  expect(await run(runtime.cancel(id))).toEqual({ runtimeState: "reusable" })
  expect(await first).toEqual({ stopReason: "cancelled" })
  expect(events.at(-1)?.payload).toMatchObject({ stopReason: "cancelled", turnState: "ended" })
  expect(await run(runtime.prompt(id, "again"))).toEqual({ stopReason: "end_turn" })
  expect(native.prompts).toEqual([
    ["thread-0", "long"],
    ["thread-0", "again"]
  ])
})

it("shares a worker only inside a matching account and workspace and releases the last user", async () => {
  const { runtime, native, sink } = await setup()
  const first = await run(runtime.createAgentSession(harness, workspace, sink))
  const second = await run(runtime.createAgentSession(harness, workspace, sink))
  const other = await run(runtime.createAgentSession(harness, "/work/b", sink))
  const profile = await run(
    runtime.createAgentSession(harness, workspace, sink, {
      id: "another-account",
      profileKind: "default"
    })
  )
  native.turns.push(...["a", "b", "c", "d"].map((text) => reply(text)))
  for (const id of [first, second, other, profile]) await run(runtime.prompt(id, "hello"))

  expect(createCodex).toHaveBeenCalledTimes(3)
  expect(native.opened).toHaveLength(4)
  await run(runtime.closeAgentSession(first))
  expect(native.closed).not.toHaveBeenCalled()
  await run(runtime.closeAgentSession(second))
  expect(native.closed).toHaveBeenCalledOnce()
})

it("refuses a missing, corrupt or cross-workspace binding before submitting a prompt", async () => {
  const { runtime, directory, sink } = await setup()
  const id = await run(runtime.createAgentSession(harness, workspace, sink))
  await run(runtime.closeAgentSession(id))
  const restore = (cwd: string) => run(runtime.loadAgentSession(harness, id, cwd, sink))
  await expect(restore("/work/b")).rejects.toThrow("missing or invalid")
  const refs = join(directory, "harness-kit")
  const file = join(refs, readdirSync(refs)[0]!)
  writeFileSync(file, JSON.stringify({ agent: "acp", id: "not-codex" }))
  await expect(restore(workspace)).rejects.toThrow("missing or invalid")
  rmSync(file)
  await expect(restore(workspace)).rejects.toThrow("missing or invalid")
  expect(createCodex).not.toHaveBeenCalled()
})

it("discovers and inspects local Codex without launching a worker or writing a chat", async () => {
  const { runtime, boot, directory, sink } = await setup()
  const found = (await run(runtime.discoverHarnesses)).find((item) => item.id === harness)
  expect(found).toMatchObject({ name: "Codex (Harness Kit)", readiness: { state: "ready" } })
  expect(await run(runtime.inspectHarness(harness, workspace))).toMatchObject({ configOptions: [] })

  const missing = boot(false)
  expect((await run(missing.discoverHarnesses)).find((item) => item.id === harness)).toMatchObject({
    readiness: { state: "unavailable" }
  })
  await expect(run(missing.createAgentSession(harness, workspace, sink))).rejects.toThrow("Codex")
  expect(readdirSync(directory)).toEqual([])
  expect(createCodex).not.toHaveBeenCalled()
})

it("rejects unsupported accounts, bots, forks and automatic replay before starting Codex", async () => {
  const { runtime, directory, sink } = await setup()
  await expect(
    run(
      runtime.createAgentSession(harness, workspace, sink, { id: "other", profileKind: "managed" })
    )
  ).rejects.toThrow("local Codex account")
  const start = (options: import("@codevisor/agent-runtime").CreateSessionOptions) =>
    run(runtime.createAgentSession(harness, workspace, sink, undefined, undefined, options))
  await expect(start({ bot: true })).rejects.toThrow("bots")
  await expect(start({ forkFrom: "chat" })).rejects.toThrow("fork")
  await expect(
    start({ resumeInterruptedTurn: { notice: "restart", stoppedTasks: [] } })
  ).rejects.toThrow("replay")
  expect(readdirSync(directory)).toEqual([])
  expect(createCodex).not.toHaveBeenCalled()
})

it("allows an untouched chat to reopen but cannot mistake a pending first turn for an empty chat", async () => {
  const { runtime, native, boot, sink } = await setup()
  const id = await run(runtime.createAgentSession(harness, workspace, sink))
  await run(runtime.closeAgentSession(id))
  const next = boot()
  const seen = Promise.withResolvers<void>()
  await run(
    next.loadAgentSession(harness, id, workspace, (event) => {
      if (event.kind === "session.output") seen.resolve()
    })
  )
  const { turn } = holdingTurn()
  native.turns.push(turn)
  const answer = run(next.prompt(id, "first"))
  await seen.promise
  await expect(run(boot().loadAgentSession(harness, id, workspace, sink))).rejects.toThrow(
    "missing or invalid"
  )
  await run(next.closeAgentSession(id))
  expect(await answer).toEqual({ stopReason: "cancelled" })
  expect(native.prompts).toEqual([["thread-0", "first"]])
})

it("streams tool results, thoughts and usage in order and keeps local Codex read-only", async () => {
  const { runtime, events, native, sink } = await setup()
  const id = await run(runtime.createAgentSession(harness, workspace, sink))
  native.turns.push({
    ...reply("answer"),
    events: (async function* (): AsyncIterable<HarnessEvent> {
      yield { type: "reasoning.delta", text: "plan" }
      yield { type: "tool.started", id: "list", name: "commandExecution", input: "ls" }
      yield { type: "tool.finished", id: "list", outcome: "success", output: "a.txt" }
      yield { type: "tool.started", id: "other", name: "search", input: { q: "one" } }
      yield { type: "tool.finished", id: "other", outcome: "error", output: "unavailable" }
      yield { type: "text.delta", text: "answer" }
      yield { type: "usage", inputTokens: 9, outputTokens: 5 }
    })()
  })
  await run(runtime.prompt(id, "where"))
  expect(createCodex).toHaveBeenCalledWith(
    expect.objectContaining({
      executable: "/bin/codex",
      sandbox: "read-only",
      approvalPolicy: "never"
    })
  )
  expect(events.map((event) => event.payload)).toMatchObject([
    { turnState: "started" },
    { sessionUpdate: "agent_thought_chunk", content: { text: "plan" } },
    {
      sessionUpdate: "tool_call",
      kind: "execute",
      toolCallId: "list",
      rawInput: { command: "ls" }
    },
    { toolCallId: "list", status: "completed", rawOutput: "a.txt" },
    { sessionUpdate: "tool_call", title: "search", rawInput: { q: "one" } },
    { toolCallId: "other", status: "failed", rawOutput: "unavailable" },
    { sessionUpdate: "agent_message_chunk", content: { text: "answer" } },
    {
      sessionUpdate: "turn_usage_update",
      tokens: { inputTokens: 9, outputTokens: 5, totalTokens: 14 }
    },
    { turnState: "ended" }
  ])
  await expect(run(runtime.setMode(id, "write"))).rejects.toThrow("read-only")
  await expect(run(runtime.setConfigOption(id, "approval", "yolo"))).rejects.toThrow("read-only")
})
