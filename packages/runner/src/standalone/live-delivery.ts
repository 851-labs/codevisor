import {
  isCompactPrompt,
  steerSettlementEvent,
  type AgentRuntimeService,
  type RuntimeEvent,
  type RuntimeEventSink
} from "@codevisor/agent-runtime"
import { PromptQueueItem, type PromptAcceptedResponse } from "@codevisor/api"
import { HttpFailure } from "@codevisor/machine-routes"
import { Effect, Schema } from "effect"

import type { ChatBindings } from "./chat-bindings.js"
import type { ChatCommandsOptions } from "./chat-commands.js"

const offer = Schema.is(
  Schema.Struct({ steer: Schema.Struct({ steerId: Schema.String, item: PromptQueueItem }) })
)
const stale = () => new HttpFailure(409, "This message already reached the agent.")
const stepRequest = Schema.is(
  Schema.Struct({
    step: Schema.Struct({
      action: Schema.Literals(["send-now", "delete"]),
      queueItemId: Schema.String,
      steerId: Schema.String
    })
  })
)
export type LiveDelivery = (
  id: string,
  submit: (turn?: string, withdrawn?: string) => Promise<unknown>
) => Promise<unknown>

export const liveDelivery = (
  bindings: ChatBindings,
  runtime: AgentRuntimeService,
  send: ChatCommandsOptions["sink"],
  attachments: ChatCommandsOptions["attachments"],
  paused: (id: string) => boolean,
  saved: () => Promise<void>,
  log: (line: string) => void
) => {
  const held = new Map<string, RuntimeEvent[]>()
  const sink = (id: string): RuntimeEventSink => {
    const deliver = send(id)
    return (event) => {
      const pending = held.get(id)
      if (!pending) return deliver(event)
      pending.push(event)
    }
  }
  const deliver: LiveDelivery = async (id, submit) => {
    const binding = bindings.get(id)
    const turn = binding?.promptId
    const agent = binding?.agentSessionId
    if (
      !turn ||
      !agent ||
      !runtime.steer ||
      paused(id) ||
      !runtime.loadedAgentSessionIds().includes(agent)
    )
      return submit()
    const result = await submit(turn)
    if (stepRequest(result)) {
      const { action, queueItemId, steerId } = result.step

      if (binding.harnessId !== "claude-code" || bindings.get(id)?.promptId !== turn || paused(id))
        throw stale()
      if (action === "delete") {
        if (
          !runtime.withdrawSteer ||
          !(await Effect.runPromise(runtime.withdrawSteer(agent, steerId)))
        )
          throw stale()
        return submit(turn, steerId)
      }
      if (!runtime.interruptStep || !(await Effect.runPromise(runtime.interruptStep(agent))))
        throw stale()
      return {
        accepted: true,
        sessionId: id,
        queueItemId,
        delivered: "steered"
      } satisfies PromptAcceptedResponse
    }
    if (!offer(result)) return result
    const { steerId, item } = result.steer
    const nextStep = binding.harnessId === "claude-code"
    const emit = send(id)
    const pending: RuntimeEvent[] = []
    let accepted = false
    try {
      const refs = item.attachments ?? []
      if (refs.length && !attachments) throw new Error("Attachments unavailable")
      const files = await (refs.length && attachments ? attachments(refs) : [])
      const input = { text: item.text, ...(refs.length ? { attachments: files } : {}) }
      if (!isCompactPrompt(item.text) && bindings.get(id)?.promptId === turn && !paused(id)) {
        held.set(id, pending)
        accepted = await Effect.runPromise(
          runtime.steer(agent, input, nextStep ? steerId : undefined)
        )
      }
    } catch (cause) {
      log("Could not steer chat " + id + ": " + String(cause))
    } finally {
      try {
        if (!nextStep || !accepted)
          await emit(
            steerSettlementEvent(agent, {
              id: steerId,
              outcome: accepted ? "absorbed" : "dropped",
              startsTurn: false
            })
          )
        for (const event of pending) await emit(event)
      } finally {
        held.delete(id)
      }
    }
    await saved()
    return {
      accepted: true,
      sessionId: id,
      queueItemId: item.id,
      delivered: accepted ? "steered" : "queued",
      ...(!accepted ? { steerDeclined: true } : {})
    } satisfies PromptAcceptedResponse
  }
  return { sink, deliver }
}
