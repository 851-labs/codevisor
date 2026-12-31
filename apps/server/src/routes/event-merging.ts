import type { PromptQueueItem } from "@codevisor/api"
import { mergeEventTexts } from "@codevisor/chat-core"

import { run, type CodevisorServerServices } from "../server-context.js"
import { isQueuedEvent } from "./queued-events.js"

export const leadingEvents = (
  queue: ReadonlyArray<PromptQueueItem>
): ReadonlyArray<PromptQueueItem> => {
  const end = queue.findIndex((item) => !isQueuedEvent(item))
  return end === -1 ? queue : queue.slice(0, end)
}

export const mergeIntoFirst = async (
  services: CodevisorServerServices,
  sessionId: string,
  events: ReadonlyArray<PromptQueueItem>
): Promise<void> => {
  const [first, ...rest] = events
  if (first === undefined || rest.length === 0) return

  const text = mergeEventTexts(events.map((event) => event.text))
  const attachments = events.flatMap((event) => event.attachments ?? [])
  await run(services.db.updatePromptQueueItem(sessionId, first.id, text, attachments))
  for (const event of rest) await run(services.db.deletePromptQueueItem(sessionId, event.id))
}
