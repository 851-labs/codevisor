import { Effect } from "effect"

import { chatRouteForId, ensureAssistantChatItem, finishAssistantChatItem } from "./chat-items.js"
import { projectChatOutput } from "./chat-output.js"
import type { ChatEventRow, ChatRows } from "./chat-rows.js"
import {
  jsonRecord,
  parseJsonRecord,
  sessionPlanFromPayload,
  type JsonRecord
} from "./event-payloads.js"
import { projectTranscriptState } from "./transcript-state.js"

const endsTurn = (event: ChatEventRow, payload: JsonRecord): boolean =>
  event.kind === "session.error" ||
  (event.kind === "session.updated" &&
    (payload.turnState === "ended" || typeof payload.stopReason === "string"))

const startAssistantTurn = (rows: ChatRows, event: ChatEventRow, payload: JsonRecord) =>
  Effect.gen(function* () {
    const turnId = typeof payload.turnId === "string" ? payload.turnId : undefined
    const itemId = yield* ensureAssistantChatItem(rows, event.created_at, turnId)
    const item = yield* rows.item(itemId)
    if (item !== undefined) {
      yield* rows.putItem({
        ...item,
        startedAt: item.startedAt ?? event.created_at,
        updatedAt: event.created_at
      })
    }
    yield* rows.onTurnStarted
    return itemId
  })

const terminalStopDetail = (event: ChatEventRow, payload: JsonRecord): string | undefined => {
  if (typeof payload.stopDetail === "string") return payload.stopDetail
  if (event.kind === "session.error" && typeof payload.message === "string") return payload.message
  return undefined
}

const projectTerminalChat = (rows: ChatRows, event: ChatEventRow, payload: JsonRecord) =>
  Effect.gen(function* () {
    const turnId = typeof payload.turnId === "string" ? payload.turnId : undefined
    const state = yield* rows.chatState
    const itemId =
      (yield* chatRouteForId(rows, "turn", turnId)) ??
      state.currentItemId ??
      (yield* rows.latestStreamingAssistant)
    if (itemId === undefined) return undefined
    yield* finishAssistantChatItem(rows, itemId, event.created_at, {
      stopReason: typeof payload.stopReason === "string" ? payload.stopReason : undefined,
      stopDetail: terminalStopDetail(event, payload),
      stopKind: typeof payload.stopKind === "string" ? payload.stopKind : undefined,
      retryable: payload.retryable === true,
      failed: event.kind === "session.error"
    })
    const after = yield* rows.chatState
    yield* rows.setChatState({ ...after, currentItemId: null })
    return itemId
  })

export const projectChatEvent = (rows: ChatRows, event: ChatEventRow) =>
  Effect.gen(function* () {
    const payload = jsonRecord(JSON.parse(event.payload))
    if (payload === undefined) return undefined
    let itemId: string | undefined
    if (event.kind === "session.updated" && payload.turnState === "started") {
      itemId = yield* startAssistantTurn(rows, event, payload)
    } else if (event.kind === "session.output") {
      itemId = yield* projectChatOutput(rows, event, payload)
    } else if (endsTurn(event, payload)) {
      itemId = yield* projectTerminalChat(rows, event, payload)
    }
    if (itemId !== undefined) yield* rows.linkEventItem(event.revision, itemId)
    yield* projectSessionEventState(rows, event, payload)
    yield* projectTranscriptState(rows, event, itemId, payload)
    return itemId
  })

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

const parksPendingQuestion = (payload: JsonRecord): boolean =>
  payload.stopKind === "pausedForUpdate" || payload.stopKind === "interrupted"

const projectPendingQuestion = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  update: string | undefined
) =>
  Effect.gen(function* () {
    if (event.kind === "session.output" && update === "question") {
      if (typeof payload.questionId === "string" && Array.isArray(payload.questions)) {
        yield* rows.setSessionValue("pendingQuestion", event.payload)
      }
      return
    }
    if (
      event.kind === "session.output" &&
      update === "question_resolved" &&
      typeof payload.questionId === "string"
    ) {
      const current = yield* rows.sessionValue("pendingQuestion")
      const projected = current === null ? undefined : parseJsonRecord(current)
      if (projected?.questionId === payload.questionId) {
        yield* rows.setSessionValue("pendingQuestion", null)
      }
      return
    }
    if (
      event.kind === "session.error" ||
      (event.kind === "session.updated" &&
        (payload.turnState === "ended" || typeof payload.stopReason === "string") &&
        !parksPendingQuestion(payload))
    ) {
      yield* rows.setSessionValue("pendingQuestion", null)
    }
  })

export const projectSessionEventState = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord
) =>
  Effect.gen(function* () {
    const update = typeof payload.sessionUpdate === "string" ? payload.sessionUpdate : undefined
    if (event.kind === "session.output" && update === "plan") {
      const plan = sessionPlanFromPayload(payload)
      if (plan !== undefined) yield* rows.setSessionValue("sessionPlan", JSON.stringify(plan))
    }
    yield* projectPendingQuestion(rows, event, payload, update)
    if (event.kind === "session.updated" && Array.isArray(payload.backgroundTasks)) {
      yield* rows.setSessionValue("backgroundTasks", JSON.stringify(payload.backgroundTasks))
    }
    if (
      (event.kind === "session.updated" || event.kind === "session.output") &&
      update === "usage_update"
    ) {
      const cost = jsonRecord(payload.cost)
      yield* rows.addUsage({
        used: finite(payload.used),
        size: finite(payload.size),
        inputTokens: finite(payload.inputTokens),
        cachedInputTokens: finite(payload.cachedInputTokens),
        outputTokens: finite(payload.outputTokens),
        reasoningOutputTokens: finite(payload.reasoningOutputTokens),
        totalTokens: finite(payload.totalTokens),
        costAmount: finite(cost?.amount),
        costCurrency: typeof cost?.currency === "string" ? cost.currency : null,
        costKind: cost?.kind === "reported" || cost?.kind === "estimated" ? cost.kind : null
      })
    }
  })
