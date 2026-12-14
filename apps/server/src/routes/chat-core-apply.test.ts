import {
  steerSettlementEvent,
  turnUsageObserved,
  usageLimitsObserved,
  type RuntimeEvent
} from "@codevisor/agent-runtime"
import type { EventEnvelope } from "@codevisor/api"
import {
  applyRuntimeEvent,
  applyRuntimeEvents,
  type ChatEventContext,
  type ChatPlatform
} from "@codevisor/chat-core"
import { makeDatabase, type OpenAssistantText } from "@codevisor/db"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished } from "vitest"

import { ExecutionAnnotator } from "./execution-annotator.js"
import { macChatStore } from "./mac-chat-store.js"

const run = Effect.runPromise

const fixture = async (overrides: Partial<ChatPlatform> = {}) => {
  const db = await run(makeDatabase({ filename: ":memory:", serverId: "core" }))
  onTestFinished(() => run(db.close))
  const project = await run(db.createProject({ folderPath: "/tmp/chat-core" }))
  const session = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
  const published: Array<EventEnvelope> = []
  const calls: Array<string> = []
  const errors: Array<string> = []
  const closed: Array<ReadonlyArray<OpenAssistantText>> = []
  const annotator = new ExecutionAnnotator()
  const platform: ChatPlatform = {
    annotate: (sessionId, event) => annotator.annotate(sessionId, event),
    turnEnding: (sessionId) => annotator.endSession(sessionId),
    observeUsageLimits: async () => {
      calls.push("observeUsageLimits")
    },
    parksQuestion: () => false,
    generatedImage: async (event) => {
      calls.push("generatedImage")
      return event
    },
    toolImages: async (event) => event,
    finishTurn: async () => {
      calls.push("finishTurn")
    },
    textRewrites: async () => [],
    accountNeedsSignIn: async (_sessionId, detail) => {
      calls.push(`accountNeedsSignIn:${detail ?? ""}`)
    },
    turnEnded: (_sessionId, event) => event,
    eventSaved: (_sessionId, event) => {
      calls.push(`saved:${event.kind}`)
    },
    textsClosed: async (_sessionId, texts) => {
      closed.push(texts)
    },
    reportError: (message) => {
      errors.push(message)
    },
    ...overrides
  }
  const publisher = {
    publish: (event: EventEnvelope) =>
      Effect.sync(() => {
        published.push(event)
      })
  }
  const context: ChatEventContext = {
    store: macChatStore(db, publisher, session.id),
    serverId: "core",
    sessionId: session.id,
    platform
  }
  const apply = (event: RuntimeEvent, saveReceipt?: () => void) =>
    applyRuntimeEvent(
      context,
      event,
      saveReceipt === undefined ? undefined : Effect.sync(saveReceipt)
    )
  const out = (payload: Record<string, unknown>) =>
    apply({ kind: "session.output", subjectId: session.id, payload })
  const updated = (payload: Record<string, unknown>) =>
    apply({ kind: "session.updated", subjectId: session.id, payload })
  const items = async () => (await run(db.getTranscriptPage(session.id, undefined, 50))).items
  const kinds = () => published.map((event) => event.kind)
  return {
    db,
    session,
    context,
    published,
    calls,
    errors,
    closed,
    apply,
    out,
    updated,
    items,
    kinds
  }
}

describe("applying a runtime event to a chat", () => {
  it("streams an assistant reply into one item and closes it at the turn's end", async () => {
    const f = await fixture()

    await f.updated({ turnId: "turn-1", turnState: "started" })
    await f.out({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello " } })
    await f.out({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "there" } })
    await f.updated({ turnId: "turn-1", turnState: "ended", stopReason: "end_turn" })

    const [reply] = await f.items()
    expect(reply).toMatchObject({ role: "assistant", text: "Hello there", isGenerating: false })
    expect(f.calls).toContain("finishTurn")
    expect(f.calls.filter((call) => call.startsWith("saved:"))).toHaveLength(4)
  })

  it("skips a prompt the harness echoes back, and keeps one that came from an event", async () => {
    const f = await fixture()

    await f.out({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "echo" } })
    await f.out({
      sessionUpdate: "user_message_chunk",
      origin: "event",
      content: { type: "text", text: "from an event" }
    })

    expect((await f.items()).map((item) => item.text)).toEqual(["from an event"])
  })

  it("hands usage limits to the platform without writing, and adds each turn's tokens", async () => {
    const f = await fixture()

    await f.apply(
      usageLimitsObserved(f.session.id, {
        state: "available",
        harnessId: "codex",
        windows: [],
        fetchedAt: "2026-12-13T00:00:00.000Z"
      })
    )
    await f.apply(turnUsageObserved(f.session.id, { inputTokens: 10, totalTokens: 10 }))
    await f.apply(turnUsageObserved(f.session.id, { inputTokens: 5, totalTokens: 5 }))

    const summary = await run(f.db.getSessionSummary(f.session.id))
    expect(f.calls).toContain("observeUsageLimits")
    expect(summary.usage).toMatchObject({ inputTokens: 15, totalTokens: 15 })
  })

  it("lands an absorbed steer as the user's message and releases a dropped one", async () => {
    const f = await fixture()
    const absorbed = await run(f.db.createPromptQueueItem(f.session.id, "also check lint"))
    await run(f.db.claimPromptQueueItem(f.session.id, absorbed.id))
    await run(f.db.markPromptQueueItemSteered(f.session.id, absorbed.id))
    const dropped = await run(f.db.createPromptQueueItem(f.session.id, "never mind"))
    await run(f.db.claimPromptQueueItem(f.session.id, dropped.id))
    await run(f.db.markPromptQueueItemSteered(f.session.id, dropped.id))

    await f.apply(
      steerSettlementEvent(f.session.id, {
        id: absorbed.id,
        outcome: "absorbed",
        startsTurn: false
      })
    )
    await f.apply(
      steerSettlementEvent(f.session.id, { id: dropped.id, outcome: "dropped", startsTurn: false })
    )

    expect((await f.items()).map((item) => [item.role, item.text])).toEqual([
      ["user", "also check lint"]
    ])
    expect((await run(f.db.listPromptQueue(f.session.id))).map((item) => item.id)).toEqual([
      dropped.id
    ])
    expect(f.kinds().filter((kind) => kind === "session.queue.updated")).toHaveLength(2)
  })

  it("lets the platform park a question and keep images, and reports closed replies", async () => {
    const f = await fixture({ parksQuestion: (_sessionId, payload) => payload.parked === true })

    await f.updated({ turnId: "turn-1", turnState: "started" })
    await f.out({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Drawing" }
    })
    await f.out({ sessionUpdate: "question_resolved", parked: true })
    await f.out({
      sessionUpdate: "tool_call_update",
      kind: "image_generation",
      toolCallId: "image-1",
      status: "completed"
    })

    expect(f.calls).toContain("generatedImage")
    expect(f.closed.flat().map((text) => text.entryKey)).not.toHaveLength(0)
    expect(f.published.some((event) => JSON.stringify(event.payload).includes("parked"))).toBe(
      false
    )
  })

  it("rewrites a reply's text the platform captured, unless it changed since", async () => {
    const f = await fixture({
      textRewrites: async (_sessionId, texts) =>
        texts.map((text) => ({
          text,
          source: "See shot.png",
          markdown: "See [shot](https://attachments.codevisor.invalid/file-1)",
          attachments: []
        }))
    })

    await f.updated({ turnId: "turn-1", turnState: "started" })
    await f.out({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "See shot.png" }
    })
    await f.updated({ turnId: "turn-1", turnState: "ended", stopReason: "end_turn" })

    expect((await f.items())[0]?.text).toBe(
      "See [shot](https://attachments.codevisor.invalid/file-1)"
    )
  })

  it("asks the platform to sign the account in again, and lets it change the turn's end", async () => {
    const f = await fixture({
      turnEnded: (_sessionId, event, payload) => ({
        ...event,
        payload: { ...payload, stopKind: "pausedForUpdate" }
      })
    })

    await f.updated({ turnId: "turn-1", turnState: "started" })
    await f.updated({
      turnId: "turn-1",
      turnState: "ended",
      stopKind: "authRequired",
      stopDetail: "Token expired"
    })

    expect(f.calls).toContain("accountNeedsSignIn:Token expired")
    expect(
      f.published.some((event) => JSON.stringify(event.payload).includes("pausedForUpdate"))
    ).toBe(true)
  })

  it("reports a reply it couldn't capture and still ends the turn", async () => {
    const f = await fixture({
      textRewrites: async () => Promise.reject(new Error("disk unavailable"))
    })

    await f.updated({ turnId: "turn-1", turnState: "started" })
    await f.out({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done" } })
    await f.updated({ turnId: "turn-1", turnState: "ended", stopReason: "end_turn" })

    expect(f.errors).toEqual([expect.stringContaining("Assistant artifact promotion failed for")])
    expect((await f.items())[0]?.isGenerating).toBe(false)
  })

  it("takes the harness's title for the chat", async () => {
    const f = await fixture()

    await f.updated({ sessionUpdate: "session_info_update", title: "  Flaky test fix  " })

    expect((await run(f.db.getSessionSummary(f.session.id))).title).toBe("Flaky test fix")
  })

  it("applies a batch in order, saving each event's receipt with it", async () => {
    const f = await fixture()
    const receipts: Array<number> = []

    await applyRuntimeEvents(f.context, [
      {
        event: {
          kind: "session.updated",
          subjectId: f.session.id,
          payload: { turnId: "turn-1", turnState: "started" }
        },
        saveReceipt: Effect.sync(() => receipts.push(1))
      },
      {
        event: {
          kind: "session.output",
          subjectId: f.session.id,
          payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } }
        },
        saveReceipt: Effect.sync(() => receipts.push(2))
      },
      {
        event: {
          kind: "session.output",
          subjectId: f.session.id,
          payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "!" } }
        }
      }
    ])

    expect(receipts).toEqual([1, 2])
    expect((await f.items())[0]?.text).toBe("Hi!")
  })
})
