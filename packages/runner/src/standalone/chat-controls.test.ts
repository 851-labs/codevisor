import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  AgentRuntimeError,
  type AgentRuntimeService,
  type RuntimeEvent,
  type RuntimeEventSink
} from "@codevisor/agent-runtime"
import { chosenMode, type RunnerChatRecovery, type SessionGoal } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect } from "effect"
import { expect, it, onTestFinished, vi } from "vitest"

import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands, type ChatCommandsOptions } from "./chat-commands.js"
import { recordingRuntime } from "./recording-runtime.test-support.js"

const goal: SessionGoal = {
  objective: "Review the diff",
  status: "paused",
  tokensUsed: 100,
  tokenBudget: 500,
  timeUsedSeconds: 8,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:08Z"
}

const setup = (harnessId = "codex") => {
  const cwd = mkdtempSync(join(tmpdir(), "chat-controls-"))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const start: RunnerChatRecovery["start"] = {
    type: "start",
    commandId: "assignment",
    harnessId,
    cwd
  }
  const cloud = { start, modeId: null, goal: null, hasHistory: false }
  const request = vi.fn<NonNullable<ChatCommandsOptions["sessionRequest"]>>(async () => cloud)
  const recover = vi.fn(async () => ({ start, recap: "Earlier messages" }))
  const launch = (overrides: Partial<AgentRuntimeService> = {}) => {
    const agent = recordingRuntime()
    const { runtime, calls } = agent
    const events: RuntimeEvent[] = []
    let emit: RuntimeEventSink
    const setGoal = vi.fn<AgentRuntimeService["setGoal"]>((id, update) =>
      Effect.sync(() => {
        calls.push("goal " + id + " " + (update.status ?? "set"))
        return goal
      })
    )
    const clearGoal = vi.fn<AgentRuntimeService["clearGoal"]>(() => Effect.void)
    const commands = makeChatCommands({
      runtime: {
        ...runtime,
        createAgentSession: (...args) => {
          emit = args[2]
          return runtime.createAgentSession(...args)
        },
        setGoal,
        clearGoal,
        ...overrides
      },
      sessionRequest: request,
      recover,
      bindings: openChatBindings(cwd),
      sink: () => (event) => {
        events.push(event)
      },
      log: () => undefined
    })
    const prompt = async (promptId: string) => {
      await commands.run("chat", {
        type: "prompt",
        assignmentId: start.commandId,
        promptId,
        text: "Go"
      })
      agent.finishTurn()
      await commands.idle()
    }
    const update = (payload: unknown) =>
      emit({ subjectId: "agent-1", kind: "session.updated", payload })
    return {
      commands,
      controls: commands.controls,
      setGoal,
      clearGoal,
      prompt,
      calls,
      events,
      update
    }
  }
  return { cwd, cloud, request, recover, launch }
}

it("finishes a pending mode change and goal edit before the first prompt and restores both after reload", async () => {
  const { launch, recover } = setup()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const first = launch({
    setMode: () =>
      Effect.promise(async () => {
        entered.resolve()
        await release.promise
        first.calls.push("planned")
      })
  })
  const mode = first.controls.setMode("chat", { modeId: "plan" })
  await entered.promise
  const edit = first.controls.setGoal("chat", { objective: goal.objective })
  const prompt = first.prompt("first")
  release.resolve()
  await Promise.all([mode, edit, prompt])
  expect(first.calls.slice(1)).toEqual(["planned", "goal agent-1 set", "prompt agent-1 Go"])
  expect(first.setGoal.mock.calls[0]?.[1]).toEqual({ objective: goal.objective })
  expect(recover).not.toHaveBeenCalled()

  const next = launch()
  await next.prompt("second")
  expect(next.calls).toEqual(["load agent-1 in plan", "goal agent-1 paused", "prompt agent-1 Go"])
  expect(next.setGoal.mock.calls[0]?.[1]).toEqual({
    objective: goal.objective,
    status: "paused",
    tokenBudget: 500
  })
})

it.each([true, false])(
  "restores Cloud controls and the recap before a cold prompt with intervening mode edit = %s",
  async (edit) => {
    const { launch, cloud, request, recover, cwd } = setup()
    request.mockResolvedValue({
      ...cloud,
      start: { ...cloud.start, configSelections: { model: "selected" } },
      hasHistory: true,
      modeId: "plan",
      goal
    })
    const agent = launch()
    if (edit) await agent.controls.setMode("chat", { modeId: "agent" })
    await agent.prompt("first")
    await agent.prompt("second")
    expect(recover).toHaveBeenCalledExactlyOnceWith("chat", "first")
    expect(agent.calls).toEqual([
      `create codex ${cwd} in ${edit ? "agent" : "plan"}`,
      "goal agent-1 paused",
      ...(edit ? ["mode agent-1 agent"] : []),
      "prompt agent-1 Earlier messages\n\nGo",
      "prompt agent-1 Go"
    ])
  }
)

it("clears an unloaded goal without starting it again and ignores a stale Cloud copy and retried edit", async () => {
  const { launch, cloud, request } = setup()
  const edit = { objective: goal.objective, clientActionId: "edit" }
  await launch().controls.setGoal("chat", edit)
  request.mockResolvedValue({ ...cloud, goal })

  const clearing = launch()
  await clearing.controls.clearGoal("chat")
  expect(clearing.setGoal).not.toHaveBeenCalled()
  expect(clearing.clearGoal).toHaveBeenCalledExactlyOnceWith("agent-1")

  const next = launch()
  expect(await next.controls.setGoal("chat", edit)).toEqual(goal)
  expect(await next.controls.state("chat")).toMatchObject({ goal: null })
  await next.prompt("after-clear")
  expect(next.calls).toEqual(["load agent-1", "prompt agent-1 Go"])
})

it("keeps harness-initiated completion and the latest inbox mode across restart", async () => {
  const { launch } = setup()
  const first = launch()
  await first.controls.setGoal("chat", { objective: goal.objective })
  await first.commands.run("chat", { type: "setMode", modeId: "plan", commandId: "mode" })
  const completed = { ...goal, status: "complete", tokensUsed: 200 }
  await first.update({ goal: completed })
  expect(first.events.at(-1)?.payload).toEqual({ goal: completed })

  const next = launch()
  expect(await next.controls.state("chat")).toEqual({ modeId: "plan", goal: completed })
  await next.prompt("follow-up")
  expect(next.calls).toEqual(["load agent-1 in plan", "prompt agent-1 Go"])
})

it("holds a prompt back when the harness can't work in the chat's mode, until another is chosen", async () => {
  const { launch } = setup()
  await launch().controls.setMode("chat", { modeId: "retired" })
  const next = launch({
    loadAgentSession: (...args) => {
      const mode = chosenMode(args[6]?.configSelections)
      if (mode !== "retired") return recordingRuntime().runtime.loadAgentSession(...args)
      return Effect.fail(
        new AgentRuntimeError({
          operation: "setMode",
          message: "The agent doesn't offer the mode “retired”.",
          modeUnavailable: true
        })
      )
    }
  })

  await next.prompt("held")
  expect(next.calls).toEqual([])
  expect(next.events.map(({ kind, payload }) => [kind, payload])).toEqual([
    [
      "session.error",
      { message: expect.stringMatching(/“retired”.*Nothing was sent\. Choose a mode/) }
    ]
  ])

  await next.controls.setMode("chat", { modeId: "plan" })
  expect(next.calls).toEqual(["mode agent-1 plan"])
})

it("never reuses controls from an earlier assignment", async () => {
  const { launch, request, cloud, cwd } = setup()
  const first = launch()
  await first.controls.setMode("chat", { modeId: "plan" })
  request.mockResolvedValue({ ...cloud, start: { ...cloud.start, commandId: "moved" } })
  const moved = launch()
  await moved.controls.setGoal("chat", { objective: goal.objective })
  expect(moved.calls).toEqual(["create codex " + cwd, "goal agent-1 set"])
  request.mockRejectedValue(new HttpFailure(404, "No such chat on this machine"))
  await expect(moved.controls.clearGoal("chat")).rejects.toMatchObject({ status: 404 })
  expect(moved.clearGoal).not.toHaveBeenCalled()
})

it("reinstates a paused Claude objective before a status-only update", async () => {
  const { launch, cloud, request } = setup("claude-code")
  request.mockResolvedValue({ ...cloud, goal: { ...goal, tokenBudget: null } })
  const agent = launch()
  await agent.controls.setGoal("chat", { status: "active" })
  expect(agent.setGoal.mock.calls.map(([, update]) => update)).toEqual([
    { objective: goal.objective },
    { status: "paused" },
    { status: "active" }
  ])
})

it("keeps the paused goal when Claude accepts the objective but fails to pause during restore", async () => {
  const { launch, cloud, request } = setup("claude-code")
  const paused = { ...goal, tokenBudget: null }
  request.mockResolvedValue({ ...cloud, goal: paused, hasHistory: true })
  const active: SessionGoal = { ...paused, status: "active" }
  const agent = launch({
    setGoal: (_, update) => {
      if (update.status === "paused")
        return Effect.fail(
          new AgentRuntimeError({ operation: "setGoal", message: "failed to pause" })
        )
      return Effect.promise(async () => {
        await agent.update({ goal: active })
        return active
      })
    }
  })
  await agent.prompt("failed")
  expect(agent.calls.at(-1)).toBe("close agent-1")
  request.mockResolvedValue({ ...cloud, goal: active })
  expect((await launch().controls.state("chat")).goal).toEqual(paused)
})
