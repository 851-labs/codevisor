import { makeCodexProvider, wireCodexClient } from "@codevisor/adapter-codex"
import { kitCodexClient, makeKitCodexPool } from "@codevisor/adapter-harness-kit"
import {
  makeAgentRuntime,
  withSessions,
  type NdjsonTransport,
  type RuntimeEvent
} from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { agentProviderFactories } from "./providers.js"

type Frame = Record<string, unknown>

const cwd = "/work"
const run = Effect.runPromise
const record = (value: unknown): value is Frame =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const command = "item/commandExecution/requestApproval"
const versionReader = () => "0.178.0"

const replyFor = (method: string, params: Frame): unknown => {
  switch (method) {
    case "thread/resume":
      return { thread: { id: params.threadId }, model: "test" }
    case "thread/fork":
      return { thread: { id: "copy" }, model: "test" }
    case "thread/read":
      return { thread: { id: params.threadId, name: "Title" } }
    case "thread/goal/set":
      return { goal: { ...params, status: "active" } }
    case "model/list":
      return {
        data: [
          {
            id: "test",
            model: "test",
            displayName: "Test",
            hidden: false,
            defaultReasoningEffort: "medium",
            supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "Medium" }]
          },
          {
            id: "advanced",
            model: "advanced",
            displayName: "Advanced",
            hidden: false,
            defaultReasoningEffort: "high",
            supportedReasoningEfforts: [{ reasoningEffort: "high", description: "High" }]
          }
        ]
      }
    case "skills/list":
      return {
        data: [
          {
            cwd,
            errors: [],
            skills: [
              {
                name: "review",
                description: "Review changes",
                path: "/work/review/SKILL.md",
                enabled: true,
                scope: "repo"
              }
            ]
          }
        ]
      }
    case "turn/start":
      return { turn: { id: "turn", status: "inProgress" } }
    default:
      return {}
  }
}

const server = () => {
  const close = vi.fn()
  const killAndWait = vi.fn(async () => {
    close()
  })
  const sent: Frame[] = []
  const replies = new Map<unknown, (value: unknown) => void>()
  const starts = new Map<string, () => void>()
  let fail: (error: Error) => void
  let receive: (frame: Frame) => void
  const notify = (method: string, params: Frame) => receive({ method, params })
  const transport: NdjsonTransport = {
    onMessage(handler) {
      receive = handler
    },
    onLine: vi.fn(),
    onFailure(handler) {
      fail = handler
    },
    close,
    isOpen: () => close.mock.calls.length === 0,
    send(frame) {
      sent.push(frame)
      if ("result" in frame || "error" in frame) {
        replies.get(frame.id)?.(frame.result ?? frame.error)
        return
      }
      if (frame.id === undefined || typeof frame.method !== "string") return
      const params = record(frame.params) ? frame.params : {}
      receive({ id: frame.id, result: replyFor(frame.method, params) })
      if (frame.method === "turn/start" && typeof params.threadId === "string") {
        notify("turn/started", { threadId: params.threadId, turn: { id: "turn" } })
        starts.get(params.threadId)?.()
      }
    }
  }
  return {
    close,
    killAndWait,
    transport,
    fail: () => fail(new Error("lost worker")),
    sent,
    notify,
    nextStart: (threadId: string) => new Promise<void>((resolve) => starts.set(threadId, resolve)),
    ask: (id: number, threadId: string, method = command) =>
      new Promise<unknown>((resolve) => {
        replies.set(id, resolve)
        receive({ method, id, params: { threadId, turnId: "turn", itemId: "tool-" + id } })
      })
  }
}

const output = () => {
  const events: RuntimeEvent[] = []
  const questions = new Map<string, (id: string) => void>()
  return {
    events,
    nextQuestion: (id: string) => new Promise<string>((resolve) => questions.set(id, resolve)),
    sink: (event: RuntimeEvent) => {
      events.push(event)
      const data = event.payload
      if (
        record(data) &&
        data.sessionUpdate === "question" &&
        typeof data.questionId === "string"
      ) {
        questions.get(event.subjectId)?.(data.questionId)
      }
    }
  }
}

const setup = (mode: string, idleTimeoutMs?: number) => {
  const servers: ReturnType<typeof server>[] = []
  const wire = mode === "regular" ? wireCodexClient : kitCodexClient
  const activity = vi.fn()
  const nextWorker = Promise.withResolvers<ReturnType<typeof server>>()
  const runtime = makeAgentRuntime({
    onSessionActivity: activity,
    env: {},
    locateExecutable: () => "/bin/codex",
    providerFactories: [
      withSessions(
        (environment) =>
          makeCodexProvider(environment, {
            connector: async () => {
              const next = server()
              servers.push(next)
              if (servers.length === 2) nextWorker.resolve(next)
              return { ...wire(next.transport), killAndWait: next.killAndWait }
            },
            ...(mode === "shared" ? { acquire: makeKitCodexPool() } : {}),
            versionReader,
            configFileReader: () => undefined
          }),
        mode !== "regular",
        {
          strategy: mode === "shared" ? "shared" : "per-session",
          ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs })
        }
      )
    ]
  })
  return { runtime, servers, activity, nextWorker: nextWorker.promise }
}

const decision = (choice: string) => ({
  outcome: "answered" as const,
  answers: { approval: { answers: [choice] } }
})

describe.each(["regular", "kit", "shared"])("Codex runner using %s", (mode) => {
  it("resumes configuration, accepts image and skill input, steers and updates goals", async () => {
    const { runtime, servers, activity } = setup(mode)
    const chat = output()
    const metadata = await run(runtime.loadAgentSession("codex", "a", cwd, chat.sink))
    expect(metadata.modes?.availableModes.some((m) => m.id === "read-only")).toBe(true)
    expect(metadata.skills?.skills).toContainEqual(expect.objectContaining({ name: "review" }))
    const app = servers[0]!
    await run(runtime.setMode("a", "read-only"))
    await run(runtime.setConfigOption("a", "model", "test"))
    expect(await run(runtime.setGoal("a", { objective: "Ship", tokenBudget: 25 }))).toMatchObject({
      objective: "Ship",
      tokenBudget: 25
    })
    await run(runtime.clearGoal("a"))
    const started = app.nextStart("a")
    const done = run(
      runtime.prompt("a", {
        text: "$review",
        attachments: [
          {
            sizeBytes: 3,
            kind: "image",
            mimeType: "image/png",
            name: "a.png",
            path: "/work/a.png"
          }
        ]
      })
    )
    await started
    expect(app.sent.find((f) => f.method === "turn/start")?.params).toMatchObject({
      threadId: "a",
      approvalPolicy: "on-request",
      model: "test",
      input: [
        { text: "$review", type: "text" },
        { path: "/work/a.png", type: "localImage" },
        { name: "review", path: "/work/review/SKILL.md", type: "skill" }
      ]
    })
    expect(await run(runtime.steer!("a", "Follow up"))).toBe(true)
    expect(app.sent.at(-1)).toMatchObject({
      method: "turn/steer",
      params: { threadId: "a", expectedTurnId: "turn" }
    })
    app.notify("turn/completed", { threadId: "a", turn: { id: "turn", status: "completed" } })
    expect(await done).toMatchObject({ stopReason: "end_turn" })
    await run(runtime.closeAgentSession("a"))
    expect(app.close).toHaveBeenCalledOnce()
    expect(activity.mock.calls.map(([event]) => event)).toEqual(
      mode === "regular" ? [] : ["resume", "prompt", "release", "close"]
    )
  })

  it("recovers both active chats on replacement workers without resubmitting either prompt", async () => {
    const { runtime, servers } = setup(mode)
    const chats = ["a", "b"].map((id) => ({ id, ...output() }))
    const load = () =>
      Promise.all(
        chats.map(({ id, sink }) => run(runtime.loadAgentSession("codex", id, cwd, sink)))
      )
    await load()
    const expected = mode === "shared" ? 1 : 2
    expect(servers).toHaveLength(expected)
    const workerFor = (id: string) =>
      servers
        .slice(-expected)
        .find((worker) =>
          worker.sent.some(
            (f) => f.method === "thread/resume" && record(f.params) && f.params.threadId === id
          )
        )!
    const begin = async (message: string) => {
      const ready = chats.map(({ id }) => workerFor(id).nextStart(id))
      const done = Promise.all(chats.map(({ id }) => run(runtime.prompt(id, message))))
      await Promise.all(ready)
      return { done }
    }
    const first = await begin("initial")
    for (const worker of servers) worker.fail()
    await first.done
    for (const chat of chats) {
      const ends = chat.events.filter((e) => record(e.payload) && e.payload.turnState === "ended")
      expect(ends).toMatchObject([
        { subjectId: chat.id, payload: { stopKind: "harnessFailed", turnId: "turn" } }
      ])
    }

    await load()
    expect(servers).toHaveLength(2 * expected)
    const sent = () => servers.flatMap((s) => s.sent.filter((f) => f.method === "turn/start"))
    expect(sent()).toHaveLength(2)
    const second = await begin("continue")
    for (const chat of chats) {
      workerFor(chat.id).notify("turn/completed", {
        threadId: chat.id,
        turn: { id: "turn", status: "completed" }
      })
    }
    await second.done
    expect(sent()).toHaveLength(4)
    for (const chat of chats) {
      expect(chat.events.at(-1)).toMatchObject({
        subjectId: chat.id,
        payload: { turnState: "ended", stopReason: "end_turn" }
      })
      await run(runtime.closeAgentSession(chat.id))
    }
  })

  it("pauses a running turn for restart only when no other chat owns the worker", async () => {
    const { runtime, servers } = setup(mode)
    const a = output()
    const b = output()
    await run(runtime.loadAgentSession("codex", "a", cwd, a.sink))
    await run(runtime.loadAgentSession("codex", "b", cwd, b.sink))
    const first = servers[0]!
    const second = servers.at(-1)!
    const start = async (app: ReturnType<typeof server>, id: string) => {
      const started = app.nextStart(id)
      const finish = run(runtime.prompt(id, "work"))
      await started
      return { finish }
    }
    const left = await start(first, "a")
    const right = await start(second, "b")
    const paused = await run(runtime.pauseForRestart!("a"))
    const retired = { runtimeState: "retire", resumesInterruptedTurn: true }
    if (mode === "shared") {
      expect(paused).toEqual({ runtimeState: "reusable" })
      expect(first.sent).toContainEqual(
        expect.objectContaining({
          method: "turn/interrupt",
          params: { threadId: "a", turnId: "turn" }
        })
      )
      first.notify("turn/completed", { threadId: "a", turn: { id: "turn", status: "interrupted" } })
    } else {
      expect(paused).toEqual(retired)
      expect(first.killAndWait).toHaveBeenCalledOnce()
    }
    await expect(left.finish).resolves.toMatchObject({ stopReason: "cancelled" })
    await run(runtime.closeAgentSession("a"))
    expect(second.killAndWait).not.toHaveBeenCalled()
    await expect(run(runtime.steer!("b", "still working"))).resolves.toBe(true)
    await expect(run(runtime.pauseForRestart!("b"))).resolves.toEqual(retired)
    await expect(right.finish).resolves.toMatchObject({ stopReason: "cancelled" })
    expect(second.killAndWait).toHaveBeenCalledOnce()
    expect(runtime.loadedAgentSessionIds()).toHaveLength(0)
  })

  it("forks, handles interleaved permission decisions and leaves the fork usable", async () => {
    const { runtime, servers } = setup(mode)
    const a = output()
    const b = output()
    await run(runtime.loadAgentSession("codex", "a", cwd, a.sink))
    const id = await run(
      runtime.createAgentSession("codex", cwd, b.sink, undefined, undefined, { forkFrom: "a" })
    )
    expect(id).toEqual("copy")
    expect(servers.length).toBe(mode === "shared" ? 1 : 2)
    const source = servers[0]!
    const copy = servers.at(-1)!
    expect(copy.sent).toContainEqual(
      expect.objectContaining({
        method: "thread/fork",
        params: expect.objectContaining({ threadId: "a" })
      })
    )
    const first = a.nextQuestion("a")
    const second = b.nextQuestion(id)
    const approval = source.ask(100, "a")
    const refusal = copy.ask(101, id, "item/fileChange/requestApproval")
    await run(runtime.answerQuestion(id, await second, decision("Deny")))
    await run(runtime.answerQuestion("a", await first, decision("Allow for session")))
    expect(await refusal).toEqual({ decision: "decline" })
    expect(await approval).toEqual({ decision: "acceptForSession" })
    expect(a.events.some((e) => e.subjectId === id)).toBe(false)
    expect(b.events.some((e) => e.subjectId === "a")).toBe(false)
    await run(runtime.closeAgentSession("a"))
    expect(copy.close).not.toHaveBeenCalled()
    await run(runtime.setGoal(id, { objective: "Fork goal" }))
    expect(copy.sent.at(-1)).toMatchObject({ method: "thread/goal/set", params: { threadId: id } })
    await run(runtime.closeAgentSession(id))
    expect(copy.close).toHaveBeenCalledOnce()
  })
})

it("restores the Codex fork ID, permission mode and model's effective effort after eviction", async ({
  onTestFinished
}) => {
  const { runtime, servers, activity, nextWorker } = setup("shared", 0)
  onTestFinished(async () => {
    await runtime.closeAllSessions?.()
  })
  const chat = output()
  const id = await run(
    runtime.createAgentSession("codex", cwd, chat.sink, undefined, undefined, {
      forkFrom: "parent"
    })
  )
  await run(runtime.setMode(id, "read-only"))
  await run(runtime.setConfigOption(id, "model", "advanced"))
  await run(runtime.setConfigOption(id, "effort", "high"))
  const settings = await run(runtime.setConfigOption(id, "model", "test"))
  expect(settings.find((setting) => setting.id === "effort")?.currentValue).toBe("medium")
  for (const input of ["first", "follow-up"]) {
    const info = await run(runtime.loadAgentSession("codex", id, cwd, chat.sink))
    expect(info.modes?.currentModeId).toEqual("read-only")
    expect(servers).toHaveLength(1)
    const started =
      input === "first"
        ? servers[0]!.nextStart(id)
        : nextWorker.then((worker) => worker.nextStart(id))
    const turn = run(runtime.prompt(id, input))
    await Promise.race([started, turn])
    const app = servers.at(-1)!
    expect(app.sent.find((f) => f.method === "turn/start")?.params).toMatchObject({
      threadId: id,
      approvalPolicy: "on-request",
      model: "test",
      effort: "medium"
    })
    app.notify("turn/completed", { threadId: id, turn: { id: "turn", status: "completed" } })
    await turn
    expect(app.close).toHaveBeenCalledOnce()
    expect(runtime.loadedAgentSessionIds()).toEqual([id])
  }
  expect(servers).toHaveLength(2)
  expect(activity.mock.calls.map(([event]) => event)).toEqual([
    "fork",
    "attach",
    "prompt",
    "release",
    "attach",
    "resume",
    "prompt",
    "release"
  ])
  expect(
    servers.flatMap((worker) => worker.sent).filter((frame) => frame.method === "thread/fork")
  ).toHaveLength(1)
})

it("the production opt-in preserves provider identities and leaves the prototype separate", () => {
  const environment = {
    env: {},
    envFor: async () => ({}),
    executableExists: () => false,
    locateExecutable: () => undefined
  }
  const ids = (setting: string) =>
    agentProviderFactories(".", setting).map((make) => make(environment).id)
  expect(ids("1")).toEqual(ids("0"))
  expect(ids("1,codex-shared")).toEqual(ids("0"))
  expect(ids("prototype")).toEqual([...ids("0"), "harness-kit"])
})
