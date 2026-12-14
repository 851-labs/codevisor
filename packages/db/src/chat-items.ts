import type { SessionGoal } from "@codevisor/api"
import { SessionGoal as SessionGoalSchema } from "@codevisor/api"
import {
  chatAssistantSummary as summarize,
  createChatItem as create,
  finishAssistantChatItem as finish,
  type AssistantSummary,
  type ChatRole,
  type CreateChatItemOptions
} from "@codevisor/chat-store"
import type Database from "better-sqlite3"
import { Effect, Schema } from "effect"

import { sqliteChatRows } from "./sqlite-chat-rows.js"

export const chatState = (
  sqlite: Database.Database,
  sessionId: string
): { next_position: number; current_item_id: string | null } => {
  const state = Effect.runSync(sqliteChatRows(sqlite, sessionId).chatState)
  return { next_position: state.nextPosition, current_item_id: state.currentItemId }
}

export const createChatItem = (
  sqlite: Database.Database,
  sessionId: string,
  role: ChatRole,
  createdAt: string,
  options: CreateChatItemOptions
): string => Effect.runSync(create(sqliteChatRows(sqlite, sessionId), role, createdAt, options))

export const setChatRoute = (
  sqlite: Database.Database,
  sessionId: string,
  key: string,
  itemId: string
): void => Effect.runSync(sqliteChatRows(sqlite, sessionId).setRoute(key, itemId))

export const chatRoute = (
  sqlite: Database.Database,
  sessionId: string,
  key: string
): string | undefined => Effect.runSync(sqliteChatRows(sqlite, sessionId).route(key))

export const chatAssistantSummary = (
  sqlite: Database.Database,
  sessionId: string,
  itemId: string
): AssistantSummary => Effect.runSync(summarize(sqliteChatRows(sqlite, sessionId), itemId))

export const finishAssistantChatItem = (
  sqlite: Database.Database,
  sessionId: string,
  itemId: string,
  completedAt: string,
  stopReason?: string
): void =>
  Effect.runSync(finish(sqliteChatRows(sqlite, sessionId), itemId, completedAt, { stopReason }))

export const sessionGoalSnapshot = (
  sqlite: Database.Database,
  sessionId: string
): SessionGoal | undefined => {
  const goal = Effect.runSync(sqliteChatRows(sqlite, sessionId).sessionValue("goalState"))
  if (goal === null) return undefined
  return Schema.decodeUnknownSync(SessionGoalSchema)(JSON.parse(goal))
}
