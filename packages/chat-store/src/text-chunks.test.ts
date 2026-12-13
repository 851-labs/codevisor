import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { chatAssistantSummary } from "./chat-items.js"
import type { ChatEventRow } from "./chat-rows.js"
import { conformanceScript } from "./conformance.js"
import { projectChatEvent } from "./event-projection.js"
import { emptyMemoryChat, memoryChatRows } from "./memory-chat-rows.js"
import { mergeTextChunks } from "./text-chunks.js"

const chunk = (seq: number, text: string, extra: Record<string, unknown> = {}) => ({
  seq,
  kind: "session.output" as const,
  payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...extra }
})

const play = (
  events: ReadonlyArray<{ readonly kind: ChatEventRow["kind"]; readonly payload: unknown }>
) => {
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
      created_at: "2026-01-01T00:00:00.000Z",
      payload: JSON.stringify(payload),
      chat_item_id: null
    }
    Effect.runSync(rows.insertEvent(event))
    Effect.runSync(projectChatEvent(rows, event))
  }
  const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)
  return {
    items: items.map((item) => [item.role, item.status, item.messageId]),
    answers: items
      .filter((item) => item.role === "assistant")
      .map((item) => Effect.runSync(chatAssistantSummary(rows, item.id))?.text),
    values: Object.fromEntries(chat.values),
    usage: chat.usage
  }
}

const splitChunks = (events: typeof conformanceScript) =>
  events.flatMap((event) => {
    const payload: unknown = event.payload
    const content: unknown = Reflect.get(Object(payload), "content")
    const text: unknown = Reflect.get(Object(content), "text")
    if (
      event.kind !== "session.output" ||
      Reflect.get(Object(content), "type") !== "text" ||
      typeof text !== "string" ||
      text === ""
    ) {
      return [event]
    }
    const pieces = text.match(/.{1,7}/gs) ?? [text]
    return pieces.map((piece) => ({
      ...event,
      payload: { ...Object(payload), content: { ...Object(content), text: piece } }
    }))
  })

describe("merging text chunks before upload", () => {
  it("joins neighbouring chunks of the same message and keeps the last sequence", () => {
    const events = [
      chunk(1, "Hel", { messageId: "m" }),
      chunk(2, "lo", { messageId: "m" }),
      chunk(3, " there", { messageId: "other" }),
      { seq: 4, kind: "session.updated" as const, payload: { title: "t" } },
      chunk(5, "", { messageId: "other" }),
      chunk(6, "again", { messageId: "other" }),
      chunk(7, "!", { messageId: "other", phase: "final" })
    ]

    expect(mergeTextChunks(events)).toEqual([
      chunk(2, "Hello", { messageId: "m" }),
      chunk(3, " there", { messageId: "other" }),
      events[3],
      events[4],
      events[5],
      events[6]
    ])
  })

  it("leaves the chat exactly as the unmerged events would", () => {
    const split = splitChunks(conformanceScript).map((event, index) => ({
      ...event,
      seq: index + 1
    }))
    const merged = mergeTextChunks(split)

    expect(merged.length).toBeLessThan(split.length)
    expect(play(merged)).toEqual(play(split))
  })
})
