import {
  steerSettlementEvent,
  turnUsageObserved,
  usageLimitsObserved,
  type RuntimeEvent
} from "@codevisor/agent-runtime/events"
import { emptyMemoryChat, memoryChatRows } from "@codevisor/chat-store"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { noPlatformWork, type ChatPlatform } from "./apply-event.js"
import { applyChatBatch, isOrderedBatch } from "./chat-batch.js"
import { rowsChatStore, sessionUsageOf } from "./rows-store.js"
import { writeUserPrompt } from "./user-prompts.js"

const setUp = (overrides: Partial<ChatPlatform> = {}) => {
  const chat = emptyMemoryChat()
  const rows = memoryChatRows(chat, "chat")
  const calls: Array<string> = []
  const turns: Array<string> = []
  const store = rowsChatStore(rows, "runner", {
    turnStarted: Effect.sync(() => turns.push("started")),
    turnEnded: Effect.sync(() => turns.push("ended"))
  })
  const platform: ChatPlatform = {
    ...noPlatformWork,
    observeUsageLimits: async () => {
      calls.push("usageLimits")
    },
    finishTurn: async () => {
      calls.push("finishTurn")
    },
    eventSaved: (_sessionId, event) => {
      calls.push(`saved:${event.kind}`)
    },
    ...overrides
  }
  const context = { store, serverId: "runner", sessionId: "chat", platform }
  const receipts = { stored: rows.receipt, record: rows.setReceipt }
  let seq = 0
  const send = (events: ReadonlyArray<Omit<RuntimeEvent, "subjectId">>, after = seq) => {
    const batch = {
      journal: "j",
      after,
      events: events.map((event) => ({ seq: ++seq, kind: event.kind, payload: event.payload }))
    }
    return applyChatBatch(context, receipts, batch)
  }
  const items = () =>
    [...chat.items.values()].toSorted((left, right) => left.position - right.position)
  return { chat, rows, store, calls, turns, send, items }
}

const updated = (payload: unknown) => ({ kind: "session.updated" as const, payload })
const output = (payload: unknown) => ({ kind: "session.output" as const, payload })

describe("the one chat event step", () => {
  it("writes a turn, skips the harness's echo of a prompt, and records how far it got", async () => {
    const f = setUp()
    const outcome = await f.send([
      output({ role: "user", text: "echo" }),
      updated({ turnId: "t", turnState: "started" }),
      output({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } }),
      updated({ turnId: "t", turnState: "ended", stopReason: "end_turn" })
    ])

    expect(outcome).toMatchObject({ kind: "applied", through: 4 })
    expect(f.items().map((item) => [item.role, item.status])).toEqual([["assistant", "complete"]])
    expect(f.turns).toEqual(["started", "ended"])
    expect(f.calls).toContain("finishTurn")
    expect(f.chat.receipts.get("j")).toBe(4)
    expect(f.chat.attention).toMatchObject({ revision: 1, turnActive: false, pendingFinish: false })
    expect(JSON.parse(f.chat.events[0]!.payload)).toMatchObject({ serverId: "runner" })
  })

  it("skips events it already has and asks for a resend after a gap", async () => {
    const f = setUp()
    await f.send([updated({ turnId: "t", turnState: "started" })])
    const replay = await applyChatBatch(
      { store: f.store, serverId: "runner", sessionId: "chat", platform: noPlatformWork },
      { stored: f.rows.receipt, record: f.rows.setReceipt },
      { journal: "j", after: 0, events: [{ seq: 1, kind: "session.updated", payload: {} }] }
    )

    expect(replay).toEqual({ kind: "applied", through: 1, applied: [] })
    expect(await f.send([updated({})], 9)).toEqual({ kind: "resend", after: 1 })
    expect(f.chat.events).toHaveLength(1)
    expect(
      isOrderedBatch({
        journal: "j",
        after: 2,
        events: [{ seq: 2, kind: "session.updated", payload: {} }]
      })
    ).toBe(false)
  })

  it("hands usage limits to the platform, adds each turn's tokens, and keeps the harness's title", async () => {
    const f = setUp()
    await f.send([
      updated(
        usageLimitsObserved("chat", {
          state: "available",
          harnessId: "codex",
          windows: [],
          fetchedAt: "2026-01-01T00:00:00.000Z"
        }).payload
      ),
      updated(turnUsageObserved("chat", { inputTokens: 10, outputTokens: 5 }).payload),
      updated(turnUsageObserved("chat", { inputTokens: 1 }).payload),
      updated({ sessionUpdate: "session_info_update", title: "  Fix the build  " })
    ])

    expect(f.calls).toContain("usageLimits")
    expect(sessionUsageOf(f.chat.usage)).toMatchObject({ inputTokens: 11, outputTokens: 5 })
    expect(f.chat.sessionState.get("session_info_update")?.payload).toContain("Fix the build")
  })

  it("records the user's own prompt, and ignores steering it has no queue for", async () => {
    const f = setUp()
    await f.store.together((writes) =>
      writeUserPrompt(writes, "cloud", {
        messageId: "p",
        text: "Do it",
        attachments: undefined,
        origin: undefined,
        startsTurn: true
      })
    )
    await f.send([
      updated(
        steerSettlementEvent("chat", { id: "s", outcome: "dropped", startsTurn: false }).payload
      )
    ])
    await f.send([
      updated(
        steerSettlementEvent("chat", { id: "s", outcome: "absorbed", startsTurn: false }).payload
      )
    ])

    expect(f.items().map((item) => item.role)).toEqual(["user", "assistant"])
  })

  it("runs tool output through the platform and annotates it", async () => {
    const seen: Array<string> = []
    const f = setUp({
      toolImages: async (event) => {
        seen.push("toolImages")
        return event
      },
      generatedImage: async (event) => {
        seen.push("generatedImage")
        return event
      },
      annotate: (_sessionId, event) => {
        seen.push("annotate")
        return [event]
      },
      turnEnded: (_sessionId, event) => {
        seen.push("turnEnded")
        return event
      }
    })
    await f.send([
      updated({ turnId: "t", turnState: "started" }),
      output({ sessionUpdate: "tool_call", toolCallId: "x", title: "Run", status: "completed" }),
      output({
        sessionUpdate: "tool_call",
        toolCallId: "y",
        kind: "image_generation",
        status: "pending"
      }),
      updated({ turnId: "t", turnState: "ended", stopReason: "end_turn", stopKind: "authRequired" })
    ])

    expect(seen).toEqual(["toolImages", "annotate", "generatedImage", "turnEnded"])
    expect(f.items()[0]?.hasDetails).toBe(true)
  })
})
