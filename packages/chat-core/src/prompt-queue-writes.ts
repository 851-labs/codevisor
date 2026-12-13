import type { EventWrites } from "./chat-writes.js"

export const writePromptQueue = (writes: EventWrites, sessionId: string): void => {
  const queue = writes.read(writes.db.listVisiblePromptQueue(sessionId))
  writes.append("session.queue.updated", sessionId, { queue })
}
