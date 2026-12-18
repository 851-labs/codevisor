import { makeAgentRuntime, withSessions } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { expect, it, vi } from "vitest"

import {
  PATH,
  ROOT,
  delivered,
  isPrompt,
  run,
  setup,
  terminal,
  text,
  turnStates
} from "./session-test-support.js"
import { event, makeSink, payload } from "./test-support.js"

it("keeps a live OpenCode decision and steering through reconnect and restores its controls on wake", async ({
  onTestFinished
}) => {
  const created = Promise.withResolvers<ReturnType<typeof setup>>()
  const resumed = Promise.withResolvers<ReturnType<typeof setup>>()
  const activity = vi.fn()
  const runtime = makeAgentRuntime({
    env: {},
    onSessionActivity: activity,
    providerFactories: [
      withSessions(
        () => ({
          id: "opencode",
          readiness: () => ({ state: "ready" }),
          createSession: (_definition, _cwd, emit) =>
            Effect.sync(() => {
              const native = setup({ emit })
              created.resolve(native)
              return native
            }),
          loadSession: (_definition, sessionId, _cwd, emit) =>
            Effect.sync(() => {
              const native = setup({ emit })
              resumed.resolve(native)
              return { ...native, sessionId }
            })
        }),
        true,
        { strategy: "shared", idleTimeoutMs: 0 }
      )
    ]
  })
  onTestFinished(async () => {
    await runtime.closeAllSessions?.()
  })

  const original = makeSink()
  const next = makeSink()
  const id = await run(runtime.createAgentSession("opencode", "/work", original.emit))
  expect(id).toBe(ROOT)
  const first = await created.promise
  await run(runtime.setConfigOption(id, "model", "opencode/m2"))
  await run(runtime.setMode(id, "plan"))
  const turn = run(runtime.prompt(id, "inspect"))
  await first.requested(isPrompt("msg_1"))
  first.queue.push(
    delivered("msg_1"),
    event("permission.asked", {
      id: "per_work",
      sessionID: id,
      action: "shell",
      resources: ["echo hi"]
    })
  )
  const asked = payload(
    await original.emitted((entry) => payload(entry).sessionUpdate === "question")
  )
  const metadata = await run(runtime.loadAgentSession("opencode", id, "/work", next.emit))
  expect(metadata.modes?.currentModeId).toBe("plan")
  expect(metadata.configOptions[0]?.currentValue).toBe("opencode/m2")
  await run(
    runtime.answerQuestion(id, String(asked.questionId), {
      outcome: "answered",
      answers: { permission: { answers: ["Reject"] } }
    })
  )
  expect(
    (await first.requested((request) => request.path.endsWith("/permission/per_work/reply"))).body
  ).toEqual({ decision: "reject" })
  expect(await run(runtime.steer!(id, "only read files", "steer-work"))).toBe(true)
  await first.requested(isPrompt("msg_2"))
  first.queue.push(delivered("msg_2"), text("inspected"), terminal("succeeded"))
  await expect(turn).resolves.toMatchObject({ stopReason: "end_turn" })
  expect(first.released()).toBe(1)
  expect(turnStates(original.events)).toEqual(["started"])
  expect(turnStates(next.events)).toEqual(["ended"])
  expect(next.updates("question_resolved")).toHaveLength(1)
  expect(next.updates("agent_message_chunk")).toHaveLength(1)

  const follow = run(runtime.prompt(id, "what changed?"))
  const second = await resumed.promise
  await second.requested(isPrompt("msg_1"))
  expect(
    second.requests.filter((item) => item.path === PATH + "/model").map((item) => item.body)
  ).toEqual([{ model: { providerID: "opencode", id: "m2" } }])
  expect(
    second.requests.filter((item) => item.path === PATH + "/agent").map((item) => item.body)
  ).toEqual([{ agent: "plan" }])
  second.queue.push(delivered("msg_1"), text("nothing"), terminal("succeeded"))
  await expect(follow).resolves.toMatchObject({ stopReason: "end_turn" })
  expect(second.released()).toBe(1)
  expect(turnStates(next.events)).toEqual(["ended", "started", "ended"])
  expect(activity.mock.calls.map(([action]) => action)).toEqual([
    "start",
    "prompt",
    "attach",
    "release",
    "resume",
    "prompt",
    "release"
  ])
})
