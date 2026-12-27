import type { EventKind } from "@codevisor/api"

import type { MemoryChat } from "./memory-chat-rows.js"

export interface ScriptedEvent {
  readonly kind: EventKind
  readonly payload: Readonly<Record<string, unknown>>
}

const long = (seed: string, length: number) =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length)

const output = (payload: Record<string, unknown>): ScriptedEvent => ({
  kind: "session.output",
  payload
})

const updated = (payload: Record<string, unknown>): ScriptedEvent => ({
  kind: "session.updated",
  payload
})

export const conformanceScript: ReadonlyArray<ScriptedEvent> = [
  output({ role: "user", text: "Plan the change", messageId: "user-1", startsTurn: true }),
  updated({ initiatedBy: "user", turnId: "turn-1", turnState: "started" }),
  updated({
    goal: {
      objective: "Ship it",
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z"
    }
  }),
  updated({ configOptions: [{ id: "model", currentValue: "fast" }] }),
  output({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } }),
  output({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "First " } }),
  output({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: long("words ", 9000) }
  }),
  output({
    sessionUpdate: "tool_call",
    toolCallId: "tool-1",
    title: "Read",
    kind: "read",
    status: "pending"
  }),
  output({
    sessionUpdate: "tool_call_update",
    toolCallId: "tool-1",
    status: "completed",
    rawOutput: { text: long("output ", 40_000) }
  }),
  output({
    sessionUpdate: "tool_call",
    toolCallId: "tool-2",
    parentToolCallId: "tool-1",
    title: "Nested",
    kind: "execute",
    status: "completed"
  }),
  output({
    sessionUpdate: "agent_message_chunk",
    parentToolCallId: "tool-1",
    content: { type: "text", text: "nested text" }
  }),
  output({
    sessionUpdate: "plan",
    entries: [{ content: "step", status: "pending", priority: "high" }]
  }),
  output({ sessionUpdate: "plan_document", markdown: "# Plan\n\nDo it." }),
  output({
    sessionUpdate: "question",
    questionId: "q-1",
    questions: [
      {
        id: "go",
        question: "Proceed?",
        header: "Go",
        options: [{ label: "Yes" }],
        allowsOther: false
      }
    ]
  }),
  output({ sessionUpdate: "question_resolved", questionId: "q-1", outcome: "answered" }),
  output({ sessionUpdate: "context_compaction", compactionId: "c-1", status: "started" }),
  output({ sessionUpdate: "context_compaction", compactionId: "c-1", status: "completed" }),
  output({ sessionUpdate: "context_compaction", compactionId: "c-2", status: "failed" }),
  output({ role: "user", text: "Also check tests", messageId: "user-2" }),
  output({
    sessionUpdate: "agent_message_chunk",
    messageId: "m-2",
    content: { type: "text", text: "Checking" }
  }),
  output({ role: "assistant", text: "identity", messageId: "m-2" }),
  output({
    sessionUpdate: "assistant_message_finalized",
    messageId: "m-2",
    markdown: "Checked the **tests**."
  }),
  output({
    sessionUpdate: "usage_update",
    used: 1200,
    size: 200_000,
    cost: { amount: 0.5, currency: "USD", kind: "reported" }
  }),
  updated({
    backgroundTasks: [{ id: "task", description: "Watch", status: "running", taskType: "monitor" }]
  }),
  updated({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "test" }] }),
  output({ sessionUpdate: "plugin_setup", setupId: "setup-1", state: "pending" }),
  output({ sessionUpdate: "plugin_setup", setupId: "setup-1", state: "finished" }),
  output({ sessionUpdate: "plugin_setup", setupId: "setup-2", state: "finished" }),
  updated({ initiatedBy: "user", turnId: "turn-1", turnState: "ended", stopReason: "end_turn" }),
  output({ role: "user", text: "Try again", messageId: "user-3", startsTurn: true }),
  updated({ initiatedBy: "user", turnId: "turn-2", turnState: "started" }),
  output({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial" } }),
  { kind: "session.error", payload: { message: "The harness stopped", stopKind: "harnessFailed" } },
  output({ role: "user", text: "Try again", messageId: "user-3" }),
  updated({ initiatedBy: "agent", turnId: "turn-3", turnState: "started" }),
  updated({ turnId: "turn-3", stopReason: "cancelled", stopKind: "interrupted", retryable: true })
]

const byKey = <A>(rows: ReadonlyArray<A>, key: (row: A) => string) =>
  rows.toSorted((left, right) => key(left).localeCompare(key(right)))

const splitAddress = (address: string) => address.split("\u0000")

export const normalizedChatDump = (chat: MemoryChat) => {
  const base = Math.min(...chat.events.map((event) => event.revision)) - 1
  const items = [...chat.items.values()].toSorted((left, right) => left.position - right.position)
  const position = new Map(items.map((item) => [item.id, item.position]))
  const ref = (id: string) => position.get(id) ?? `missing:${id}`
  const rebase = (key: string) =>
    key
      .replace(/^text:(\d+)$/, (_, revision: string) => `text:${Number(revision) - base}`)
      .replace(/^steered:(.+)$/, (_, id: string) => `steered:${String(ref(id))}`)
  const relative = (revision: number) => (revision <= 1 ? revision : revision - base)
  return {
    state: {
      nextPosition: chat.state.nextPosition,
      current: chat.state.currentItemId === null ? null : ref(chat.state.currentItemId)
    },
    items: items.map(({ id: _id, createdAt: _created, updatedAt: _updated, ...item }) => ({
      ...item,
      startedAt: item.startedAt !== null,
      completedAt: item.completedAt !== null,
      planProposedAt: item.planProposedAt !== null,
      planResumedAt: item.planResumedAt !== null
    })),
    parts: byKey(
      [...chat.parts.entries()].map(([address, part]) => {
        const [itemId = "", kind = ""] = splitAddress(address)
        return { item: ref(itemId), kind, ...part }
      }),
      (part) => `${String(part.item)}:${part.kind}`
    ),
    routes: byKey(
      [...chat.routes.entries()].map(([key, itemId]) => ({ key: rebase(key), item: ref(itemId) })),
      (route) => route.key
    ),
    entries: byKey(
      [...chat.entries.values()].map((entry) => ({
        ...entry,
        itemId: ref(entry.itemId),
        key: rebase(entry.key),
        position: relative(entry.position),
        revision: relative(entry.revision)
      })),
      (entry) => `${String(entry.itemId)}:${entry.key}`
    ),
    heads: byKey(
      [...chat.heads.entries()].map(([address, key]) => {
        const [itemId = "", parent = ""] = splitAddress(address)
        return { item: ref(itemId), parent, key: rebase(key) }
      }),
      (head) => `${String(head.item)}:${head.parent}`
    ),
    texts: byKey(
      [...chat.chunks.entries()]
        .filter(([, chunks]) => chunks.length > 0)
        .map(([address, chunks]) => {
          const [itemId = "", key = ""] = splitAddress(address)
          return { item: ref(itemId), key: rebase(key), chunks }
        }),
      (text) => `${String(text.item)}:${text.key}`
    ),
    bodies: byKey(
      [...chat.bodies.entries()].map(([address, body]) => {
        const [itemId = "", key = "", field = ""] = splitAddress(address)
        return {
          item: ref(itemId),
          key,
          field,
          revision: relative(body.field.revision),
          encoding: body.field.encoding,
          sizeBytes: body.field.sizeBytes,
          chunks: body.chunks
        }
      }),
      (body) => `${String(body.item)}:${body.key}:${body.field}`
    ),
    values: Object.fromEntries(
      [...chat.values.entries()]
        .filter(([name]) => name !== "lastEventAt")
        .toSorted(([left], [right]) => left.localeCompare(right))
    ),
    usage: chat.usage,
    sessionState: Object.fromEntries(
      [...chat.sessionState.entries()]
        .map(([key, state]) => [key, { ...state, revision: relative(state.revision) }] as const)
        .toSorted(([left], [right]) => left.localeCompare(right))
    ),
    events: chat.events.map((event) => ({
      revision: relative(event.revision),
      kind: event.kind,
      payload: event.payload,
      item: event.chat_item_id === null ? null : ref(event.chat_item_id)
    }))
  }
}

export const transcriptReadScenario = () => {
  const prompt = "a".repeat(8191) + "😀" + "b".repeat(62061)
  const answer = long("Streaming answer ", 30000)
  const plan = long("# Plan\n", 27000)
  const rawOutput = { text: long("File contents ", 40000) }
  const events = [
    updated({ turnId: "t", turnState: "started" }),
    ...Array.from({ length: 33 }, (_, index) =>
      output({
        sessionUpdate: "tool_call",
        toolCallId: "step-" + index,
        title: "Step " + index,
        status: "completed"
      })
    ),
    output({
      sessionUpdate: "tool_call",
      toolCallId: "read",
      title: "Read",
      status: "completed",
      rawOutput
    }),
    output({ sessionUpdate: "plan_document", markdown: plan }),
    output({
      sessionUpdate: "agent_message_chunk",
      messageId: "answer",
      content: { type: "text", text: answer }
    })
  ]
  return { prompt, answer, plan, rawOutput, events }
}
