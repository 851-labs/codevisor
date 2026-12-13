import type { SteerSettlement } from "@codevisor/agent-runtime"

import type { EventWrites } from "./chat-writes.js"
import { writePromptQueue } from "./prompt-queue-writes.js"
import { queuedPrompt, writeUserPrompt } from "./user-prompts.js"

export const settleSteeredPrompt = (
  writes: EventWrites,
  serverId: string,
  sessionId: string,
  settlement: SteerSettlement
): void => {
  if (settlement.outcome === "dropped") {
    writes.read(writes.db.releaseSteeredPromptQueueItems(sessionId, settlement.id))
    writePromptQueue(writes, sessionId)
    return
  }
  const item = writes.read(writes.db.takeSteeredPromptQueueItem(sessionId, settlement.id))
  if (item === undefined) return

  writePromptQueue(writes, sessionId)
  writeUserPrompt(writes, serverId, sessionId, {
    ...queuedPrompt(item),
    startsTurn: settlement.startsTurn
  })
  writes.read(writes.db.completePromptQueueItem(sessionId, item.id))
}
