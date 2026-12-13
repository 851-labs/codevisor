import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import type { ChatEventRow } from "./chat-rows.js"
import { conformanceScript } from "./conformance.js"
import { projectChatEvent } from "./event-projection.js"
import { completedApps, questionSummaries, renderChatItem } from "./item-render.js"
import { emptyMemoryChat, memoryChatRows } from "./memory-chat-rows.js"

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
      created_at: "2026-01-01T00:00:00.000Z",
      payload: JSON.stringify(payload),
      chat_item_id: null
    }
    Effect.runSync(rows.insertEvent(event))
    Effect.runSync(projectChatEvent(rows, event))
  }
  const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)
  const render = (index: number, pending?: string) =>
    Effect.runSync(renderChatItem(rows, items[index]!.id, pending))
  return { chat, rows, items, render }
}

describe("rendering a chat item for the apps", () => {
  it("renders user prompts and assistant turns with their text, plan, questions and stops", () => {
    const { render } = play(conformanceScript)
    const prompt = render(0)!
    const turn = render(1, "q-other")!

    expect(prompt).toMatchObject({
      renderable: true,
      item: { role: "user", text: "Plan the change" }
    })
    expect(prompt.item.textResource?.entryKey).toBe("message::user-1")
    expect(turn.item).toMatchObject({
      role: "assistant",
      planDocument: "# Plan\n\nDo it.",
      interactions: [{ id: "q-1", kind: "question", answer: { outcome: "cancelled" } }]
    })
    expect(turn.item.text.startsWith("First words")).toBe(true)
    expect(render(5)!.item).toMatchObject({ stopKind: "harnessFailed", isGenerating: false })
    expect(render(6)!.item).toMatchObject({ retryable: true, stopReason: "cancelled" })
  })

  it("shows only a finished compaction, and skips items that aren't user or assistant", () => {
    const { render, rows, chat } = play([
      { kind: "session.output", payload: { role: "system", text: "note" } },
      { kind: "session.updated", payload: { turnId: "t", turnState: "started" } },
      {
        kind: "session.output",
        payload: { sessionUpdate: "context_compaction", compactionId: "c", status: "completed" }
      }
    ])

    expect(render(0)).toBeUndefined()
    expect(render(1)!.item.compaction).toBe("completed")
    expect(Effect.runSync(renderChatItem(rows, "missing", undefined))).toBeUndefined()
    expect(chat.items.size).toBe(2)
  })

  it("collects setup requests, plugin setups and app views", () => {
    const setup = { questionId: "s", questions: [{ presentation: "computerUsePermissions" }] }
    expect(questionSummaries([setup, undefined], undefined)).toEqual({
      setupRequests: [
        { questionId: "s", presentation: "computerUsePermissions", outcome: "cancelled" }
      ],
      interactions: []
    })
    expect(
      questionSummaries([{ ...setup, outcome: "answered" }], undefined).setupRequests[0]?.outcome
    ).toBe("answered")
    const app = {
      viewId: "v",
      machineId: "m",
      serverId: "s",
      serverName: "Zillow",
      toolName: "search",
      resourceUri: "ui://zillow/search"
    }
    const execution = (state: string) => ({
      status: "completed",
      _meta: { codevisorExecution: { state, apps: [app, app] } }
    })
    expect(completedApps([execution("completed"), execution("failed"), undefined])).toHaveLength(1)
  })
})
