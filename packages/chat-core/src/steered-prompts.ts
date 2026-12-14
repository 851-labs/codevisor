import type { SteerSettlement } from "@codevisor/agent-runtime/events"
import { Effect } from "effect"

import type { ChatWrites } from "./chat-writes.js"
import { writePromptQueue } from "./prompt-queue-writes.js"
import { queuedPrompt, writeUserPrompt } from "./user-prompts.js"

export const settleSteeredPrompt = (
  writes: ChatWrites,
  serverId: string,
  settlement: SteerSettlement
) =>
  Effect.gen(function* () {
    if (settlement.outcome === "dropped") {
      yield* writes.releaseSteeredPrompts(settlement.id)
      yield* writePromptQueue(writes)
      return
    }
    const item = yield* writes.takeSteeredPrompt(settlement.id)
    if (item === undefined) return
    yield* writePromptQueue(writes)
    yield* writeUserPrompt(writes, serverId, {
      ...queuedPrompt(item),
      startsTurn: settlement.startsTurn
    })
    yield* writes.completePrompt(item.id)
  })
