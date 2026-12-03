import type { PromptQueueItem } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"

import type { EventWrites } from "../event-writes.js"
import { appendAndPublish, run, type EventFanout } from "../server-context.js"

export const publishPromptQueue = async (
  db: CodevisorDatabaseService,
  fanout: EventFanout,
  sessionId: string
): Promise<ReadonlyArray<PromptQueueItem>> => {
  const queue = await run(db.listVisiblePromptQueue(sessionId))
  await appendAndPublish(db, fanout, "session.queue.updated", sessionId, { queue })
  return queue
}

export const writePromptQueue = (writes: EventWrites, sessionId: string): void => {
  const queue = writes.read(writes.db.listVisiblePromptQueue(sessionId))
  writes.append("session.queue.updated", sessionId, { queue })
}
