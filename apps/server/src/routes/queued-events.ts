import type { PromptQueueItem } from "@codevisor/api"

export const isQueuedEvent = (item: Pick<PromptQueueItem, "origin">): boolean =>
  item.origin === "system"
