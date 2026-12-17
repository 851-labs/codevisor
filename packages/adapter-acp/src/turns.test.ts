import { AgentRuntimeError, type RuntimeEvent } from "@codevisor/agent-runtime"
import { Effect } from "effect"
import { expect, it, vi } from "vitest"

import { payloadString, run } from "./test-support.js"
import { makeAcpTurns } from "./turns.js"

const setup = (ignoreCancel: boolean) => {
  const received = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<{ stopReason: string }>()
  const events: RuntimeEvent[] = []
  const prompt = vi.fn(() =>
    Effect.promise(() => {
      received.resolve()
      return reply.promise
    })
  )
  const cancel = vi.fn(() =>
    Effect.sync(() => {
      if (!ignoreCancel) reply.resolve({ stopReason: "cancelled" })
    })
  )
  const handle = makeAcpTurns(
    { prompt, cancel },
    "s",
    async (event) => {
      events.push(event)
    },
    "Agent",
    undefined,
    ignoreCancel ? 1 : 1500
  )
  return { received, reply, events, prompt, cancel, handle }
}

it.each([false, true])(
  "ends the original turn once when the agent ignores cancel = %s",
  async (ignored) => {
    const { received, reply, events, cancel, handle } = setup(ignored)
    const pending = run(handle.prompt("test"))
    await received.promise
    const result = await run(handle.cancel)
    expect(result.runtimeState).toBe(ignored ? "retire" : "reusable")
    expect(cancel).toHaveBeenCalledExactlyOnceWith("s")
    await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
    reply.resolve({ stopReason: "end_turn" })
    await reply.promise
    expect(events).toHaveLength(2)
    expect(events[0]?.payload).toMatchObject({ turnState: "started" })
    const turnId = payloadString(events[0]!, "turnId")
    expect(turnId).toBeTruthy()
    expect(events[1]?.payload).toMatchObject({
      turnState: "ended",
      stopReason: "cancelled",
      turnId
    })
  }
)

it("does not dispatch a prompt cancelled while preparing the account", async () => {
  const { events, prompt, cancel } = setup(false)
  const preparing = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  const handle = makeAcpTurns(
    { prompt, cancel },
    "s",
    async (event) => {
      events.push(event)
    },
    "Agent",
    {
      id: "account",
      profileKind: "managed",
      beforeTurn: () => {
        preparing.resolve()
        return ready.promise
      }
    }
  )
  const pending = run(handle.prompt("test"))
  await preparing.promise
  const cancelling = run(handle.cancel)
  ready.resolve()
  await expect(cancelling).resolves.toEqual({ runtimeState: "reusable" })
  await expect(pending).resolves.toEqual({ stopReason: "cancelled" })
  expect(prompt).not.toHaveBeenCalled()
  expect(events).toHaveLength(2)
})

it.each([
  [
    "ACP connection closed",
    false,
    "harnessFailed",
    "Agent disconnected before finishing this turn."
  ],
  ["exit 1, token=private", false, "harnessFailed", "exit 1, token=<redacted>"],
  ["session ended", true, "authRequired", "Agent isn't signed in. Sign in to continue."]
] as const)(
  "ends the prompt on worker exit with %s",
  async (message, authRequired, stopKind, stopDetail) => {
    const events: RuntimeEvent[] = []
    const failure = new AgentRuntimeError({ operation: "prompt", message, authRequired })
    const handle = makeAcpTurns(
      { prompt: () => Effect.fail(failure), cancel: () => Effect.void, exited: () => true },
      "s",
      async (event) => {
        events.push(event)
      },
      "Agent"
    )
    await expect(run(handle.prompt("test"))).resolves.toMatchObject({
      stopKind,
      stopReason: "end_turn"
    })
    expect(events).toHaveLength(2)
    expect(events[1]?.payload).toMatchObject({
      turnState: "ended",
      turnId: payloadString(events[0]!, "turnId"),
      stopKind,
      stopDetail
    })
  }
)

it("preserves RPC failures on a live connection", async () => {
  const failure = new AgentRuntimeError({ operation: "prompt", message: "model unavailable" })
  const handle = makeAcpTurns(
    { prompt: () => Effect.fail(failure), cancel: () => Effect.fail(failure), exited: () => false },
    "s",
    async () => {},
    "Agent"
  )
  await expect(run(handle.prompt("test"))).rejects.toMatchObject({ message: failure.message })
  await expect(run(handle.cancel)).rejects.toMatchObject({ message: failure.message })
})

it.each([true, false])(
  "retires a worker lost during cancellation, notify failed = %s",
  async (reject) => {
    const events: RuntimeEvent[] = []
    const active = Promise.withResolvers<void>()
    const disconnect = Promise.withResolvers<void>()
    const failure = new AgentRuntimeError({ operation: "prompt", message: "ACP connection closed" })
    let exited = false
    const handle = makeAcpTurns(
      {
        prompt: () =>
          Effect.promise(() => {
            active.resolve()
            return disconnect.promise
          }).pipe(Effect.andThen(Effect.fail(failure))),
        cancel: () =>
          Effect.suspend(() => {
            exited = true
            if (reject) return Effect.fail(failure)
            disconnect.resolve()
            return Effect.void
          }),
        exited: () => exited
      },
      "s",
      async (event) => {
        events.push(event)
      },
      "Agent"
    )
    const pending = run(handle.prompt("test"))
    await active.promise
    await expect(run(handle.cancel)).resolves.toEqual({ runtimeState: "retire" })
    await expect(pending).resolves.toMatchObject({ stopReason: "cancelled" })
    expect(events).toHaveLength(2)
    expect(events[1]?.payload).toMatchObject({
      turnId: payloadString(events[0]!, "turnId"),
      turnState: "ended",
      stopReason: "cancelled"
    })
  }
)
