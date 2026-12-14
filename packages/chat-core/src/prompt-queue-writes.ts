import { Effect } from "effect"

import type { ChatWrites } from "./chat-writes.js"

export const writePromptQueue = (writes: ChatWrites) =>
  Effect.flatMap(writes.visiblePromptQueue, (queue) =>
    writes.append("session.queue.updated", { queue })
  )
