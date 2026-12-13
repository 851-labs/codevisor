import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { chatAssistantSummary, createChatItem } from "./chat-items.js"
import type { ChatEventRow } from "./chat-rows.js"
import { conformanceScript } from "./conformance.js"
import { projectChatEvent } from "./event-projection.js"
import { emptyMemoryChat, memoryChatRows } from "./memory-chat-rows.js"
import { readTranscriptText } from "./transcript-text.js"

const play = (events: ReadonlyArray<{ kind: ChatEventRow["kind"]; payload: unknown }>) => {
  const chat = emptyMemoryChat()
  const rows = memoryChatRows(chat)
  for (const { kind, payload } of events) {
    const revision = Effect.runSync(rows.nextRevision)
    const event: ChatEventRow = {
      session_id: rows.chatId,
      revision,
      global_event_id: null,
      server_id: "test",
      kind,
      created_at: `2026-01-01T00:00:${String(revision).padStart(2, "0")}.000Z`,
      payload: JSON.stringify(payload),
      chat_item_id: null
    }
    Effect.runSync(rows.insertEvent(event))
    Effect.runSync(projectChatEvent(rows, event))
  }
  return { chat, rows }
}

describe("the shared chat projection", () => {
  it("turns a scripted chat into items, a transcript and chat state", () => {
    const { chat, rows } = play(conformanceScript)
    const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)

    expect(items.map((item) => [item.role, item.status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
      ["user", "complete"],
      ["assistant", "complete"],
      ["user", "complete"],
      ["assistant", "failed"],
      ["assistant", "complete"]
    ])
    expect(items[5]).toMatchObject({ stopDetail: "The harness stopped", stopKind: "harnessFailed" })
    expect(items[6]).toMatchObject({ stopReason: "cancelled", retryable: true })
    expect(chat.state.currentItemId).toBeNull()
    expect(chat.values.get("pendingQuestion")).toBeNull()
    expect(chat.values.get("goalState")).toContain("Ship it")
    expect(chat.usage).toMatchObject({ used: 1200, costCurrency: "USD", costKind: "reported" })
    expect(chat.sessionState.has("available_commands_update")).toBe(true)
    expect(chat.events.filter((event) => event.chat_item_id !== null).length).toBeGreaterThan(20)

    const answer = Effect.runSync(chatAssistantSummary(rows, items[3]!.id))
    expect(answer).toMatchObject({
      text: "Checked the **tests**.",
      messageId: "m-2",
      phase: "final"
    })
    const long = Effect.runSync(chatAssistantSummary(rows, items[1]!.id))
    expect(long.text).toMatch(/^First words words/)
    expect(long.planDocument).toBe("# Plan\n\nDo it.")
    expect(Effect.runSync(readTranscriptText(rows, items[1]!.id, "plan"))).toBe("# Plan\n\nDo it.")
    expect([...chat.bodies.values()].map((body) => body.field.field)).toEqual(["rawOutput"])
  })

  it("keeps a steered prompt's earlier messages with the section they started in", () => {
    const { chat } = play([
      { kind: "session.updated", payload: { turnId: "t", turnState: "started" } },
      {
        kind: "session.output",
        payload: {
          sessionUpdate: "agent_message_chunk",
          messageId: "m",
          content: { type: "text", text: "a" }
        }
      },
      { kind: "session.output", payload: { role: "user", text: "steer", messageId: "u" } },
      {
        kind: "session.output",
        payload: {
          sessionUpdate: "agent_message_chunk",
          messageId: "m",
          content: { type: "text", text: "b" }
        }
      },
      {
        kind: "session.output",
        payload: {
          sessionUpdate: "tool_call",
          toolCallId: "image",
          kind: "image_generation",
          status: "completed",
          rawOutput: {
            attachment: {
              fileId: "f",
              kind: "image",
              name: "a.png",
              mimeType: "image/png",
              sizeBytes: 1
            }
          }
        }
      },
      {
        kind: "session.output",
        payload: { sessionUpdate: "assistant_text_rewritten", itemId: "missing" }
      },
      {
        kind: "session.updated",
        payload: { turnId: "t", turnState: "ended", stopReason: "end_turn" }
      }
    ])
    const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)

    expect(items.map((item) => item.role)).toEqual(["assistant", "user", "assistant"])
    const steered = [...chat.entries.values()].filter((entry) => entry.key === "message::m")
    expect(steered.map((entry) => entry.itemId)).toEqual([items[0]!.id])
    expect(chat.chunks.get(`${items[0]!.id}\u0000message::m`)?.map((chunk) => chunk.text)).toEqual([
      "ab"
    ])
    expect(chat.routes.get("turn:t")).toBe(items[2]!.id)
    expect(items[2]!.attachments).toContain('"fileId":"f"')
  })

  it("creates items at an explicit position and with seeded text and plan", () => {
    const chat = emptyMemoryChat()
    const rows = memoryChatRows(chat)
    const id = Effect.runSync(
      createChatItem(rows, "assistant", "2026-01-01T00:00:00.000Z", {
        status: "complete",
        position: 5,
        text: "imported",
        planDocument: "plan",
        hasDetails: true,
        origin: "event"
      })
    )

    expect(chat.items.get(id)).toMatchObject({ position: 5, hasDetails: true, origin: "event" })
    expect(chat.state.nextPosition).toBe(6)
    expect(Effect.runSync(readTranscriptText(rows, id, "imported-text"))).toBe("imported")
    expect(Effect.runSync(readTranscriptText(rows, id, "plan", 2))).toBe("pl")
  })
})
