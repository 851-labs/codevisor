import type { TurnTokens } from "@codevisor/agent-runtime"
import type { SessionUsage } from "@codevisor/api"

import type { EventWrites } from "../event-writes.js"

const tokenFields = [
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "totalTokens"
] as const

export const usageAfterTurn = (
  writes: EventWrites,
  sessionId: string,
  tokens: TurnTokens
): Readonly<Record<string, unknown>> => {
  const session = writes.read(writes.db.getSessionSummary(sessionId))
  return { sessionUpdate: "usage_update", ...addedTokens(session.usage, tokens) }
}

const addedTokens = (
  usage: SessionUsage | undefined,
  tokens: TurnTokens
): Readonly<Record<string, number>> =>
  Object.fromEntries(
    tokenFields.flatMap((field) => {
      const turn = tokens[field]
      if (turn === undefined) return []
      return [[field, (usage?.[field] ?? 0) + turn]]
    })
  )
