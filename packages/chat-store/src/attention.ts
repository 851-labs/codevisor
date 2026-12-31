import type { TurnFailure } from "@codevisor/api"
import { Effect } from "effect"

import type { ChatEventRow, ChatRows } from "./chat-rows.js"
import {
  conversationEventPayload,
  jsonRecord,
  parseJsonRecord,
  type JsonRecord
} from "./event-payloads.js"

export const ATTENTION_SETTLE_GRACE_MS = 12_000

export type RuntimeState = "running" | "idle" | "requires_action"

export interface AttentionState {
  readonly revision: number
  readonly turnActive: boolean
  readonly runtimeState: RuntimeState
  readonly hasRuntimeState: boolean
  readonly currentModeId: string | null
  readonly pendingPlanApproval: boolean
  readonly errored: boolean
  readonly pendingFinish: boolean
  readonly settleDueAt: string | null
  readonly lastTurnFailure: TurnFailure | null
}

export const quietAttention: AttentionState = {
  revision: 0,
  turnActive: false,
  runtimeState: "idle",
  hasRuntimeState: false,
  currentModeId: null,
  pendingPlanApproval: false,
  errored: false,
  pendingFinish: false,
  settleDueAt: null,
  lastTurnFailure: null
}

export interface AttentionFacts {
  readonly harnessId: string
  readonly held: boolean
  readonly hasQueuedPrompts: boolean
  readonly turnHasPlan: boolean
}

export interface AttentionEvent {
  readonly kind: string
  readonly createdAt: string
  readonly payload: JsonRecord
}

export interface AttentionStep {
  readonly state: AttentionState
  readonly finishedTurn: boolean
}

const isUpdatePause = (payload: JsonRecord): boolean => payload.stopKind === "pausedForUpdate"

export const isAttentionTurnEnd = (kind: string, payload: JsonRecord): boolean =>
  kind === "session.error" ||
  (kind === "session.updated" &&
    (payload.turnState === "ended" || typeof payload.stopReason === "string"))

const terminalError = (kind: string, payload: JsonRecord): boolean =>
  kind === "session.error" ||
  typeof payload.stopDetail === "string" ||
  (typeof payload.stopReason === "string" &&
    payload.stopReason !== "end_turn" &&
    payload.stopReason !== "cancelled")

const turnFailureOf = (payload: JsonRecord): TurnFailure =>
  payload.stopKind === "usageLimit" ? "usageLimit" : "error"

const finish = (state: AttentionState): AttentionState => ({
  ...state,
  revision: state.revision + 1,
  pendingFinish: false,
  settleDueAt: null
})

const runtimeStateOf = (value: unknown): RuntimeState =>
  value === "running" || value === "idle" || value === "requires_action" ? value : "idle"

export const attentionBeforeTurnEnd = (
  state: AttentionState,
  { kind, payload }: AttentionEvent
): AttentionState => {
  let next = state
  if (kind === "session.updated" && typeof payload.modeId === "string") {
    next = {
      ...next,
      currentModeId: payload.modeId,
      pendingPlanApproval: payload.modeId === "plan" ? next.pendingPlanApproval : false
    }
  }
  if (kind === "session.updated" && typeof payload.runtimeState === "string") {
    next = { ...next, runtimeState: runtimeStateOf(payload.runtimeState), hasRuntimeState: true }
  }
  if (kind === "session.updated" && payload.turnState === "started") {
    next = {
      ...next,
      turnActive: true,
      settleDueAt: null,
      errored: payload.initiatedBy === "agent" ? next.errored : false,
      lastTurnFailure: null
    }
  } else if (isAttentionTurnEnd(kind, payload) && !isUpdatePause(payload)) {
    const failed = terminalError(kind, payload)
    next = {
      ...next,
      lastTurnFailure: failed ? turnFailureOf(payload) : null
    }
  }
  const conversation = kind === "session.output" ? conversationEventPayload(payload) : undefined
  if (conversation?.role === "user") {
    const starts = payload.startsTurn === true
    next = {
      ...next,
      pendingPlanApproval: false,
      errored: false,
      turnActive: starts ? true : next.turnActive,
      settleDueAt: starts ? null : next.settleDueAt
    }
  }
  return next
}

export const attentionAtTurnEnd = (
  state: AttentionState,
  { kind, createdAt, payload }: AttentionEvent,
  facts: AttentionFacts
): AttentionStep => {
  if (!isAttentionTurnEnd(kind, payload)) return { state, finishedTurn: false }
  if (isUpdatePause(payload)) return { state: { ...state, turnActive: false }, finishedTurn: false }
  const ended = { ...state, turnActive: false }
  const initiatedBy = payload.initiatedBy === "agent" ? "agent" : "user"
  const needsPlanApproval =
    initiatedBy === "user" &&
    facts.harnessId === "codex" &&
    ended.currentModeId === "plan" &&
    facts.turnHasPlan
  if (terminalError(kind, payload)) {
    return { state: finish({ ...ended, errored: true }), finishedTurn: true }
  }
  if (needsPlanApproval) {
    return {
      state: { ...ended, pendingPlanApproval: true, pendingFinish: false, settleDueAt: null },
      finishedTurn: false
    }
  }
  if (facts.held) {
    return { state: { ...ended, pendingFinish: true, settleDueAt: null }, finishedTurn: false }
  }
  if (facts.hasQueuedPrompts) {
    return { state: { ...ended, pendingFinish: true, settleDueAt: createdAt }, finishedTurn: false }
  }
  return { state: finish(ended), finishedTurn: true }
}

const settleDue = (now: string): string =>
  new Date(Date.parse(now) + ATTENTION_SETTLE_GRACE_MS).toISOString()

const awaitsSettling = (state: AttentionState): boolean => state.pendingFinish && !state.turnActive

export interface AttentionSettle extends AttentionStep {
  readonly nextDueAt?: string
}

export const settleAttention = (
  state: AttentionState,
  facts: Pick<AttentionFacts, "held" | "hasQueuedPrompts">,
  now: string
): AttentionSettle => {
  if (!awaitsSettling(state)) return { state, finishedTurn: false }
  if (facts.held) return { state: { ...state, settleDueAt: null }, finishedTurn: false }
  if (facts.hasQueuedPrompts) return { state, finishedTurn: false }
  const dueAt = state.settleDueAt ?? settleDue(now)
  const scheduled = { ...state, settleDueAt: dueAt }
  if (dueAt > now) return { state: scheduled, finishedTurn: false, nextDueAt: dueAt }
  return { state: finish(scheduled), finishedTurn: true }
}

const goalActive = (raw: string | null): boolean =>
  raw !== null && parseJsonRecord(raw)?.status === "active"

export const projectChatAttention = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string | undefined
) =>
  Effect.gen(function* () {
    const payload = jsonRecord(JSON.parse(event.payload))
    if (payload === undefined) return false
    const attentionEvent = { kind: event.kind, createdAt: event.created_at, payload }
    const held = goalActive(yield* rows.sessionValue("goalState"))
    const before = attentionBeforeTurnEnd(yield* rows.attention, attentionEvent)
    if (!isAttentionTurnEnd(event.kind, payload) && !awaitsSettling(before)) {
      yield* rows.setAttention(before, held)
      return false
    }

    const facts: AttentionFacts = {
      harnessId: yield* rows.harnessId,
      held,
      hasQueuedPrompts: yield* rows.hasQueuedPrompts,
      turnHasPlan: itemId !== undefined && ((yield* rows.part(itemId, "plan")) ?? "").length > 0
    }
    const ended = attentionAtTurnEnd(before, attentionEvent, facts)
    const settled = settleAttention(ended.state, facts, event.created_at)
    yield* rows.setAttention(settled.state, held)
    return ended.finishedTurn || settled.finishedTurn
  })
