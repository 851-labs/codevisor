import { describe, expect, it } from "vitest"

import {
  ATTENTION_SETTLE_GRACE_MS,
  attentionAtTurnEnd,
  attentionBeforeTurnEnd,
  quietAttention,
  settleAttention,
  type AttentionEvent,
  type AttentionFacts,
  type AttentionState
} from "./attention.js"
import type { JsonRecord } from "./event-payloads.js"

const at = "2026-01-01T00:00:00.000Z"
const facts: AttentionFacts = {
  harnessId: "claude-code",
  held: false,
  hasQueuedPrompts: false,
  turnHasPlan: false
}
const updated = (payload: JsonRecord): AttentionEvent => ({
  kind: "session.updated",
  createdAt: at,
  payload
})
const prompt = (startsTurn: boolean): AttentionEvent => ({
  kind: "session.output",
  createdAt: at,
  payload: { kind: "conversation", role: "user", text: "hi", startsTurn }
})
const working: AttentionState = { ...quietAttention, turnActive: true }

const endTurn = (
  state: AttentionState,
  payload: JsonRecord,
  extra: Partial<AttentionFacts> = {}
) => {
  const event = updated({ turnState: "ended", ...payload })
  return attentionAtTurnEnd(attentionBeforeTurnEnd(state, event), event, { ...facts, ...extra })
}

describe("chat attention", () => {
  it("counts a turn that ends cleanly as finished", () => {
    const { state, finishedTurn } = endTurn(working, { stopReason: "end_turn" })
    expect(finishedTurn).toBe(true)
    expect(state).toMatchObject({
      revision: 1,
      turnActive: false,
      errored: false,
      lastTurnFailure: null
    })
  })

  it("marks a failed turn errored and says why", () => {
    expect(endTurn(working, { stopReason: "max_tokens" }).state).toMatchObject({
      errored: true,
      lastTurnFailure: "error"
    })
    expect(endTurn(working, { stopDetail: "limit", stopKind: "usageLimit" }).state).toMatchObject({
      errored: true,
      lastTurnFailure: "usageLimit"
    })
    const error: AttentionEvent = { kind: "session.error", createdAt: at, payload: {} }
    expect(attentionAtTurnEnd(working, error, facts)).toMatchObject({ finishedTurn: true })
  })

  it("does not count a turn paused for an update", () => {
    const { state, finishedTurn } = endTurn(working, { stopKind: "pausedForUpdate" })
    expect(finishedTurn).toBe(false)
    expect(state).toEqual({ ...quietAttention, turnActive: false })
  })

  it("leaves events that end nothing alone", () => {
    const event = updated({ title: "x" })
    expect(attentionAtTurnEnd(working, event, facts)).toEqual({
      state: working,
      finishedTurn: false
    })
  })

  it("waits for plan approval after a Codex plan turn", () => {
    const planning = attentionBeforeTurnEnd(working, updated({ modeId: "plan" }))
    const { state, finishedTurn } = endTurn(planning, {}, { harnessId: "codex", turnHasPlan: true })
    expect(finishedTurn).toBe(false)
    expect(state).toMatchObject({ pendingPlanApproval: true, currentModeId: "plan" })
    const leftPlan = attentionBeforeTurnEnd(state, updated({ modeId: "default" }))
    expect(leftPlan.pendingPlanApproval).toBe(false)
  })

  it("holds the finish while a goal runs, then settles after the grace period", () => {
    const held = endTurn(working, {}, { held: true })
    expect(held).toMatchObject({
      finishedTurn: false,
      state: { pendingFinish: true, settleDueAt: null }
    })

    const scheduled = settleAttention(held.state, { held: false, hasQueuedPrompts: false }, at)
    const dueAt = new Date(Date.parse(at) + ATTENTION_SETTLE_GRACE_MS).toISOString()
    expect(scheduled).toMatchObject({ finishedTurn: false, nextDueAt: dueAt })
    expect(
      settleAttention(scheduled.state, { held: false, hasQueuedPrompts: false }, dueAt)
    ).toMatchObject({
      finishedTurn: true,
      state: { pendingFinish: false, settleDueAt: null, revision: 1 }
    })
    expect(
      settleAttention(scheduled.state, { held: true, hasQueuedPrompts: false }, dueAt).state
        .settleDueAt
    ).toBeNull()
  })

  it("holds the finish while prompts are queued", () => {
    const queued = endTurn(working, {}, { hasQueuedPrompts: true })
    expect(queued.state).toMatchObject({ pendingFinish: true, settleDueAt: at })
    expect(settleAttention(queued.state, { held: false, hasQueuedPrompts: true }, at)).toEqual({
      state: queued.state,
      finishedTurn: false
    })
    expect(settleAttention(working, facts, at)).toEqual({ state: working, finishedTurn: false })
  })

  it("clears errors and starts work when someone sends a prompt", () => {
    const errored = { ...quietAttention, errored: true, pendingPlanApproval: true }
    expect(attentionBeforeTurnEnd(errored, prompt(true))).toMatchObject({
      errored: false,
      pendingPlanApproval: false,
      turnActive: true
    })
    expect(attentionBeforeTurnEnd(errored, prompt(false)).turnActive).toBe(false)
  })

  it("keeps an error across a turn an agent starts, and tracks the runtime state", () => {
    const errored = { ...quietAttention, errored: true }
    expect(
      attentionBeforeTurnEnd(errored, updated({ turnState: "started", initiatedBy: "agent" }))
        .errored
    ).toBe(true)
    expect(attentionBeforeTurnEnd(errored, updated({ turnState: "started" })).errored).toBe(false)
    expect(
      attentionBeforeTurnEnd(quietAttention, updated({ runtimeState: "requires_action" }))
    ).toMatchObject({
      runtimeState: "requires_action",
      hasRuntimeState: true
    })
    expect(
      attentionBeforeTurnEnd(quietAttention, updated({ runtimeState: "odd" })).runtimeState
    ).toBe("idle")
  })
})
