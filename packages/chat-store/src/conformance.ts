import type { EventKind } from "@codevisor/api"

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
    questions: [{ question: "Proceed?", header: "Go", options: [{ label: "Yes" }] }]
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
