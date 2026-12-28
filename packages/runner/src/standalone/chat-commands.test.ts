import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  AgentRuntimeError,
  type AgentRuntimeService,
  type RuntimeEvent,
  type RuntimeEventSink
} from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished } from "vitest"

import { idleRuntime } from "../test-support.js"
import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands, type ChatCommandsOptions } from "./chat-commands.js"
import { recordingRuntime } from "./recording-runtime.test-support.js"

const dataDir = () => {
  const directory = mkdtempSync(join(tmpdir(), "runner-chats-"))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const commandsFor = (
  directory: string,
  runtime: AgentRuntimeService,
  recover: ChatCommandsOptions["recover"] = async () => undefined,
  attachments?: ChatCommandsOptions["attachments"]
) => {
  const events: Array<readonly [string, RuntimeEvent]> = []
  const activity: Array<boolean> = []
  const bindings = openChatBindings(directory)
  const commands = makeChatCommands({
    runtime,
    bindings,
    recover,
    attachments,
    activity: (running) => activity.push(running),
    sink: (chatId) => (event) => {
      events.push([chatId, event])
    },
    log: () => undefined
  })
  return { commands, bindings, events, activity }
}

const start = { type: "start", commandId: "s1", harnessId: "claude", cwd: "/work" } as const

describe("chat commands", () => {
  it("retires a running helper without reloading it or replaying a late prompt after restart", async () => {
    const dir = dataDir()
    const { runtime, calls, finishTurn } = recordingRuntime()
    const { commands } = commandsFor(dir, runtime)
    await commands.run("child", start)
    await commands.run("child", { type: "prompt", promptId: "p", text: "go" })
    await commands.retire("child")
    finishTurn()
    await commands.idle()
    const next = commandsFor(dir, runtime)
    await next.commands.run("child", { type: "prompt", promptId: "late", text: "late" })
    expect(calls.slice(2)).toEqual(["cancel agent-1", "close agent-1"])
  })

  it("uses saved Codex settings before prompting and keeps later edits across restarts", async () => {
    const dir = dataDir()
    const { runtime, calls } = recordingRuntime()
    const configSelections = { speed: "fast", effort: "high", model: "gpt-5.5" }
    const first = commandsFor(dir, runtime, async () => ({
      start: { ...start, harnessId: "codex", configSelections },
      recap: ""
    }))
    const prompt = { type: "prompt", promptId: "first", text: "start" } as const
    await first.commands.run("chat", prompt)
    expect(calls).toEqual([
      "create codex /work",
      "config agent-1 model gpt-5.5",
      "config agent-1 effort high",
      "config agent-1 speed fast",
      "prompt agent-1 start"
    ])
    const updated = { ...configSelections, effort: "low" }
    await first.commands.configure("chat", "effort", async () => updated)
    expect(calls.at(-1)).toBe("config agent-1 effort low")
    const next = recordingRuntime()
    await commandsFor(dir, next.runtime).commands.run("chat", { ...prompt, promptId: "second" })
    expect(next.calls).toContain("config agent-1 effort low")
  })

  it("recovers a chat on an empty disk once and continues in its new session", async () => {
    const directory = dataDir()
    const agent = recordingRuntime()
    const requests: Array<string> = []
    const { commands } = commandsFor(directory, agent.runtime, async (chatId, promptId) => {
      requests.push(chatId + "/" + promptId)
      return { start, recap: "Earlier conversation" }
    })
    const prompt = { type: "prompt", assignmentId: "s1", promptId: "p1", text: "continue" } as const
    await commands.run("chat", prompt)
    agent.finishTurn()
    await commands.idle()
    await commands.run("chat", prompt)
    await commands.run("chat", { ...prompt, promptId: "p2", text: "more" })
    agent.finishTurn()
    await commands.idle()
    expect(requests).toEqual(["chat/p1"])
    expect(agent.calls).toEqual([
      "create claude /work",
      "prompt agent-1 Earlier conversation\n\ncontinue",
      "prompt agent-1 more"
    ])
    expect(openChatBindings(directory).get("chat")).toMatchObject({
      agentSessionId: "agent-1",
      assignmentId: "s1"
    })
  })

  it("declines stale deliveries and replaces a stale disk binding after a transfer back", async () => {
    const agent = recordingRuntime()
    const { commands } = commandsFor(dataDir(), agent.runtime, async (_, id) =>
      id === "old" ? undefined : { start: { ...start, commandId: "new", cwd: "/moved" }, recap: "" }
    )
    const prompt = {
      type: "prompt",
      promptId: "old",
      assignmentId: "new",
      text: "continue"
    } as const
    await commands.run("chat", prompt)
    await commands.run("chat", start)
    await commands.run("chat", { ...prompt, promptId: "current" })
    agent.finishTurn()
    await commands.idle()
    expect(agent.calls).toEqual([
      "create claude /work",
      "create claude /moved",
      "prompt agent-1 continue"
    ])
  })

  it("uses a recap for a lost conversation but surfaces other load failures without starting over", async () => {
    for (const conversationMissing of [true, false]) {
      const directory = dataDir()
      await commandsFor(directory, recordingRuntime().runtime).commands.run("chat", start)
      const agent = recordingRuntime()
      const runtime = {
        ...agent.runtime,
        loadAgentSession: () =>
          Effect.fail(
            new AgentRuntimeError({
              operation: "loadSession",
              message: "unavailable",
              conversationMissing
            })
          )
      }
      const { commands, events } = commandsFor(directory, runtime, async () => ({
        start,
        recap: "recap"
      }))
      await commands.run("chat", { type: "prompt", promptId: "more", text: "next" })
      agent.finishTurn()
      await commands.idle()
      if (conversationMissing)
        expect(agent.calls).toEqual(["create claude /work", "prompt agent-1 recap\n\nnext"])
      else {
        expect(agent.calls).toEqual([])
        expect(events[0]?.[1].kind).toBe("session.error")
      }
    }
  })

  it("starts a chat's session, runs its prompts once, and remembers the turn until it ends", async () => {
    const directory = dataDir()
    const { runtime, calls, finishTurn } = recordingRuntime()
    const { commands, bindings } = commandsFor(directory, runtime)

    await commands.run("chat", start)
    await commands.run("chat", { type: "prompt", promptId: "p1", text: "hello" })
    await commands.run("chat", { type: "prompt", promptId: "p1", text: "hello" })

    expect(calls).toEqual(["create claude /work", "prompt agent-1 hello"])
    expect(bindings.get("chat")).toMatchObject({ agentSessionId: "agent-1", promptId: "p1" })
    expect(bindings.cwdOf("AGENT-1")).toBe("/work")
    finishTurn()
    await commands.idle()
    expect(bindings.get("chat")?.promptId).toBeUndefined()
  })

  it("loads the session again after a restart and settles a turn the restart cut off", async () => {
    const directory = dataDir()
    const before = recordingRuntime()
    await commandsFor(directory, before.runtime).commands.run("chat", start)
    await commandsFor(directory, before.runtime).commands.run("chat", {
      type: "prompt",
      promptId: "p1",
      text: "first"
    })

    const after = recordingRuntime()
    const restarted = commandsFor(directory, after.runtime)
    await restarted.commands.settleLostTurns()
    expect(restarted.events).toEqual([
      [
        "chat",
        {
          kind: "session.updated",
          subjectId: "agent-1",
          payload: { stopReason: "end_turn", stopKind: "interrupted" }
        }
      ]
    ])
    expect(restarted.bindings.get("chat")?.promptId).toBeUndefined()

    await restarted.commands.run("chat", { type: "prompt", promptId: "p2", text: "second" })
    expect(after.calls).toEqual(["load agent-1", "prompt agent-1 second"])
  })

  it("passes the other commands to the chat's session", async () => {
    const { runtime, calls } = recordingRuntime()
    const { commands } = commandsFor(dataDir(), runtime)
    await commands.run("chat", start)
    await commands.run("chat", { type: "steer", steerId: "st", text: "faster" })
    await commands.run("chat", { type: "cancel", commandId: "c" })
    await commands.run("chat", {
      type: "answer",
      commandId: "a",
      questionId: "q",
      outcome: "answered",
      answers: { pick: { answers: ["yes"] } }
    })
    await commands.run("chat", { type: "setMode", commandId: "m", modeId: "plan" })
    await commands.run("chat", { type: "close", commandId: "x" })

    expect(calls.slice(1)).toEqual([
      "steer agent-1 faster st",
      "cancel agent-1",
      "answer agent-1 q answered",
      "mode agent-1 plan",
      "close agent-1"
    ])
  })

  it("refuses a command for a chat it never started", async () => {
    const { commands } = commandsFor(dataDir(), recordingRuntime().runtime)

    await expect(commands.run("other", { type: "cancel", commandId: "c" })).rejects.toThrow(
      "hasn't started chat other"
    )
  })
})

it.each(["codex", "claude-code"])(
  "continues the interrupted %s turn once without ending it in Cloud or replaying its prompt",
  async (harnessId) => {
    const dir = dataDir()
    const before = recordingRuntime()
    let emit!: RuntimeEventSink
    const runtime: AgentRuntimeService = {
      ...before.runtime,
      createAgentSession: (harness, cwd, sink) => {
        emit = sink
        return before.runtime.createAgentSession(harness, cwd, sink)
      },
      pauseForRestart: (subjectId) =>
        Effect.promise(async () => {
          await emit({
            kind: "session.updated",
            subjectId,
            payload: { turnState: "ended", stopReason: "cancelled" }
          })
          before.finishTurn()
          return { runtimeState: "retire" as const, resumesInterruptedTurn: true }
        })
    }
    const first = commandsFor(dir, runtime)
    const prompt = { type: "prompt", promptId: "original", text: "append once" } as const
    await first.commands.run("chat", { ...start, harnessId })
    await first.commands.run("chat", prompt)
    await expect(first.commands.pauseForUpdate()).rejects.toThrow("starting")
    await emit({ kind: "session.updated", subjectId: "agent-1", payload: { turnState: "started" } })
    await first.commands.pauseForUpdate()
    await first.commands.idle()
    expect(first.events).toHaveLength(1)
    expect(first.activity).toEqual([true, false])
    const after = recordingRuntime()
    const resumed: string[] = []
    const next = commandsFor(dir, {
      ...after.runtime,
      loadAgentSession: (harness, id, cwd, sink, account, gateway, options) => {
        if (options?.resumeInterruptedTurn) resumed.push(id)
        emit = sink
        return after.runtime.loadAgentSession(harness, id, cwd, sink, account, gateway, options)
      }
    })
    await next.commands.settleLostTurns()
    await next.commands.run("chat", prompt)
    expect(after.calls).toEqual(["load agent-1"])
    await emit({ kind: "session.updated", subjectId: "agent-1", payload: { turnState: "started" } })
    await emit({
      kind: "session.updated",
      subjectId: "agent-1",
      payload: { turnState: "ended", stopReason: "end_turn" }
    })
    expect(next.events).toHaveLength(1)
    expect(next.activity).toEqual([true, false])
    expect(next.events[0]?.[1].payload).toMatchObject({ turnState: "ended" })
    expect(resumed).toEqual(["agent-1"])
    const later = commandsFor(dir, recordingRuntime().runtime)
    await later.commands.settleLostTurns()
    expect(later.events).toEqual([])
    expect(later.bindings.get("chat")?.promptId).toBeUndefined()
  }
)

it("grants both Codex and Claude their own chat's tools, including on reload", async () => {
  const directory = dataDir()
  const created: string[] = []
  const tools = { name: "codevisor", url: "http://localhost", bearerToken: "private" }
  const record = (id: string, harness: string, gateway: unknown) => {
    expect(gateway).toEqual({ ...tools, bearerToken: id })
    created.push(harness + " " + id)
  }
  const connect = () =>
    makeChatCommands({
      runtime: {
        ...idleRuntime(),
        createAgentSession: (harness, _cwd, _sink, account, gateway) =>
          Effect.sync(() => {
            record(account!.id, harness, gateway)
            return account!.id
          }),
        loadAgentSession: (harness, sessionId, _cwd, _sink, account, gateway) =>
          Effect.sync(() => {
            record(account!.id, harness, gateway)
            return { sessionId, configOptions: [] }
          }),
        prompt: () => Effect.succeed({ stopReason: "end_turn" })
      },
      account: async (_binding, chatId) => ({ profileKind: "managed", env: {}, id: chatId }),
      tools: (id) => ({ ...tools, bearerToken: id }),
      bindings: openChatBindings(directory),
      recover: async (id) => ({
        start: { ...start, harnessId: id === "parent" ? "codex" : "claude-code" },
        recap: ""
      }),
      sink: () => () => undefined,
      log: () => undefined
    })
  for (const promptId of ["first", "second"]) {
    const commands = connect()
    for (const chat of ["parent", "child"])
      await commands.run(chat, { type: "prompt", promptId, text: "continue" })
    await commands.idle()
  }
  expect(created).toEqual([
    "codex parent",
    "claude-code child",
    "codex parent",
    "claude-code child"
  ])
})

it("resolves file references before starting an attachment-only prompt and stops on missing files", async () => {
  const { runtime, finishTurn } = recordingRuntime()
  const prompts: unknown[] = []
  const file = { name: "image.png", mimeType: "image/png", kind: "image", sizeBytes: 12 } as const
  const resolved = { ...file, path: "/private/image.png" }
  const { commands, events } = commandsFor(
    dataDir(),
    {
      ...runtime,
      prompt: (id, input) => {
        prompts.push(input)
        return runtime.prompt(id, input)
      }
    },
    undefined,
    async (refs) => {
      if (refs[0]?.fileId !== "ready") throw new Error("missing")
      return [resolved]
    }
  )
  await commands.run("chat", start)
  await commands.run("chat", {
    type: "prompt",
    promptId: "1",
    text: "",
    attachments: [{ ...file, fileId: "missing" }]
  })
  expect(prompts).toEqual([])
  expect(events.at(-1)?.[1].kind).toBe("session.error")
  await commands.run("chat", {
    type: "prompt",
    promptId: "2",
    text: "",
    attachments: [{ ...file, fileId: "ready" }]
  })
  expect(prompts).toEqual([{ text: "", attachments: [resolved] }])
  finishTurn()
})

it("steers the bound turn with files and journals the acceptance before an overlapping turn end", async () => {
  const agent = recordingRuntime()
  let sink: RuntimeEventSink | undefined
  const file = { kind: "image", mimeType: "image/png", name: "pic.png", sizeBytes: 45 } as const
  const item = {
    id: "edit",
    sessionId: "chat",
    createdAt: "now",
    updatedAt: "now",
    text: "see this",
    attachments: [{ ...file, fileId: "picture" }]
  }
  const runtime: AgentRuntimeService = {
    ...agent.runtime,
    createAgentSession: (...args) => {
      sink = args[2]
      return agent.runtime.createAgentSession(...args)
    },
    steer: (id, input) =>
      Effect.promise(async () => {
        expect(id).toBe("agent-1")
        expect(input).toEqual({ text: item.text, attachments: [{ ...file, path: "/picture.png" }] })
        await sink?.({
          kind: "session.updated",
          subjectId: id,
          payload: { turnState: "ended", stopReason: "end_turn" }
        })
        return true
      })
  }
  const { commands, events } = commandsFor(dataDir(), runtime, undefined, async () => [
    { ...file, path: "/picture.png" }
  ])
  await commands.run("chat", { ...start, harnessId: "codex" })
  await commands.run("chat", { type: "prompt", promptId: "running", text: "work" })
  const response = await commands.deliver("chat", async (turn) => {
    expect(turn).toBe("running")
    return { steer: { steerId: "lease", item } }
  })
  expect(response).toMatchObject({ delivered: "steered", queueItemId: "edit" })
  expect(events.map((e) => e[1].payload)).toMatchObject([
    { sessionUpdate: "steer_settled", steerId: "lease", outcome: "absorbed", startsTurn: false },
    { turnState: "ended" }
  ])
  agent.finishTurn()
})

it("reports a declined steer to Cloud and never injects a stale offer into another turn", async () => {
  const agent = recordingRuntime()
  const { commands, events } = commandsFor(dataDir(), {
    ...agent.runtime,
    steer: () => Effect.succeed(false)
  })
  await commands.run("chat", { ...start, harnessId: "codex" })
  await commands.run("chat", { type: "prompt", promptId: "active", text: "first" })
  const offered = {
    steer: {
      steerId: "one",
      item: { sessionId: "chat", id: "user", text: "change", createdAt: "now", updatedAt: "now" }
    }
  }
  expect(await commands.deliver("chat", async () => offered)).toMatchObject({
    delivered: "queued",
    steerDeclined: true
  })
  expect(events[0]?.[1].payload).toMatchObject({ outcome: "dropped", steerId: "one" })
  agent.finishTurn()
  await commands.idle()
  expect(await commands.deliver("chat", async (turn) => ({ idle: !turn }))).toEqual({ idle: true })
})

it("interrupts or withdraws a pending Claude step without injecting the prompt again", async () => {
  const agent = recordingRuntime()
  const { commands, events } = commandsFor(dataDir(), {
    ...agent.runtime,
    interruptStep: () => Effect.succeed(true),
    withdrawSteer: (_, id) => Effect.succeed(id === "claim")
  })
  await commands.run("chat", { ...start, harnessId: "claude-code" })
  await commands.run("chat", { type: "prompt", promptId: "active", text: "first" })
  const step = { steerId: "claim", queueItemId: "item" }
  const item = { sessionId: "chat", id: "item", text: "change", createdAt: "now", updatedAt: "now" }
  await commands.deliver("chat", async () => ({ steer: { steerId: "claim", item } }))
  expect(events).toEqual([])
  expect(
    await commands.deliver("chat", async () => ({ step: { ...step, action: "send-now" } }))
  ).toMatchObject({ delivered: "steered" })
  expect(
    await commands.deliver(
      "chat",
      async (_, withdrawn) => withdrawn ?? { step: { ...step, action: "delete" } }
    )
  ).toBe("claim")
  expect(agent.calls.filter((call) => call.startsWith("steer"))).toEqual([
    "steer agent-1 change claim"
  ])
  agent.finishTurn()
})
