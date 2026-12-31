import type { ChatEntryRow } from "@codevisor/chat-store"

export const mayHoldApps = ({ payload }: Pick<ChatEntryRow, "payload">): boolean =>
  payload.includes('"codevisorExecution"') && payload.includes('"apps"')

export const appFreeRevision = (entry: ChatEntryRow): number | null =>
  entry.category === "tool" && !mayHoldApps(entry) ? entry.revision : null
