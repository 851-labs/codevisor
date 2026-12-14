import type { TurnTokens } from "@codevisor/agent-runtime/events"
import type { SessionUsage } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatWrites } from "./chat-writes.js"

const tokenFields = [
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "totalTokens"
] as const

export const usageAfterTurn = (writes: ChatWrites, tokens: TurnTokens) =>
  Effect.map(writes.usage, (usage): Readonly<Record<string, unknown>> => ({
    sessionUpdate: "usage_update",
    ...addedTokens(usage, tokens)
  }))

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
