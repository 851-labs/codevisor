import assert from "node:assert/strict"
import { test } from "node:test"

import { workingSteps } from "./working-steps.mjs"

const target = { id: "turn", chat: "chat", revision: 3, cursor: 103 }
const title = "Comparing sidebar colors"
const reading = { kind: "read", text: "Reading a file" }
const visible = { kind: "commentary", text: title }

function page(...entries) {
  return { itemId: target.id, eventCursor: target.cursor, revision: target.revision, entries }
}

function project(...entries) {
  return workingSteps(page(...entries), target)
}

function call(position, status = "pending", kind = "read") {
  const toolCallId = "call-" + position
  const key = "tool:" + toolCallId
  const payload = {
    toolCallId,
    sessionUpdate: "tool_call",
    kind,
    status,
    isSnapshot: true,
    title: "Do not send this title",
    rawInput: { path: "private file" },
    content: [{ text: "private result" }],
    statePosition: position,
    stateRevision: position
  }
  return { key, position, revision: position, payload }
}

function note(position, text = title) {
  const messageId = "m" + position
  const key = "message::" + messageId
  const field = {
    name: "text",
    sizeBytes: 2 * text.length,
    encoding: "text",
    generation: 0,
    revision: position
  }
  const payload = {
    sessionUpdate: "agent_message_patch",
    messageId,
    chatItemId: "turn",
    phase: "commentary",
    text,
    totalLength: text.length,
    offset: 0,
    generation: 0,
    statePosition: position,
    stateRevision: position,
    detailResource: { itemId: "turn", entryKey: key, fields: [field] }
  }
  return { key, position, revision: position, payload }
}

test("active and settled calls group around commentary without retaining raw input, results or titles", () => {
  const rows = [
    call(1, "completed"),
    call(2, "completed"),
    note(3),
    call(4),
    call(5, "in_progress", "execute")
  ]
  assert.deepEqual(project(...rows), [
    { kind: "read", text: "Read 2 files" },
    visible,
    { kind: "other", text: "Using 2 tools" }
  ])
  assert.deepEqual(project(call(1), call(2, "completed")), [
    reading,
    { kind: "read", text: "Read a file" }
  ])
  assert.deepEqual(
    project(call(1, "failed", "execute"), call(2, "cancelled"), call(3, "pending", "private-kind")),
    [
      { kind: "execute", text: "Tool failed", failed: true },
      { kind: "read", text: "Tool cancelled" },
      { kind: "other", text: "Using a tool" }
    ]
  )
})

test("recent complete commentary survives label projection, limited to the last three notes", () => {
  const rows = Array.from({ length: 6 }, (_, i) => note(10 + i, "Update " + i))
  assert.deepEqual(
    project(...rows).map((row) => row.text),
    ["Update 3", "Update 4", "Update 5"]
  )
  const link = note(1, "See [the code](file:///private/example) for the details.")
  assert.deepEqual(project(link), [{ kind: "commentary", text: "See the code for the details." }])
  const long = Array.from({ length: 3 }, (_, i) => note(i + 5, "x".repeat(4088)))
  assert.equal(project(...long).length, 2)
  assert.deepEqual(project(note(1, "🌗".repeat(2000))), [])
})

test("no progress title comes from thought, hidden, ambiguous or incomplete text", () => {
  for (const amendment of [
    { phase: undefined },
    { phase: "analysis" },
    { phase: "final" },
    { channel: "analysis" },
    { sessionUpdate: "agent_thought_chunk" },
    { offset: 1 },
    { totalLength: title.length + 2 },
    { subagent: true, parentToolCallId: "parent" },
    { messageId: "unrelated" },
    { attribution: {} },
    { origin: "event" },
    { hidden: true },
    { _meta: { private: true } },
    { statePosition: 0 },
    { stateRevision: 2 },
    { detailResource: null },
    { generation: 2 },
    { audience: ["assistant"] },
    { speaker: "agent" },
    { truncated: true }
  ]) {
    const row = note(1)
    Object.assign(row.payload, amendment)
    assert.deepEqual(project(row, call(2)), [reading], JSON.stringify(amendment))
  }
  for (const text of [
    "",
    "  ",
    "<codevisor-event>private",
    "<codevi",
    "a\u202eb",
    "a\x00b",
    "[title](private",
    "[ref]: https://private"
  ]) {
    assert.deepEqual(project(note(1, text)), [], JSON.stringify(text))
  }
  const row = note(2)
  row.payload.detailResource.fields[0].revision++
  assert.deepEqual(project(row), [])
})

test("tool summaries require a complete public top-level snapshot with consistent state", () => {
  for (const fields of [
    { isSnapshot: false },
    { parentToolCallId: "parent" },
    { codevisorSubagent: {} },
    { stateRevision: 2 },
    { statePosition: 2 },
    { hidden: true },
    { toolCallId: "name" },
    { audience: ["assistant"] },
    { status: "private" },
    { _meta: { isPrivate: true } },
    { sessionUpdate: "tool_call_update" },
    { detailResource: { itemId: "elsewhere" } },
    { visibility: "internal" },
    { origin: "event" },
    { partial: true }
  ]) {
    const row = call(1)
    Object.assign(row.payload, fields)
    assert.deepEqual(project(row), [], JSON.stringify(fields))
  }
  const row = call(1)
  row.payload.detailResource = { itemId: "turn", entryKey: row.key, fields: [{ name: "rawInput" }] }
  assert.deepEqual(project(row), [reading])
})

test("a malformed page, duplicate or foreign entry invalidates the whole timeline", () => {
  for (const change of [
    { itemId: "different" },
    { sessionId: "elsewhere" },
    { eventCursor: 102 },
    { revision: 4 },
    { truncated: true },
    { nextAfter: "later" },
    { hidden: true },
    { entries: null },
    { entries: [call(1), null] },
    { entries: [call(2), call(1)] },
    { entries: [call(1), call(1)] },
    { entries: [call(1), { ...call(2), key: call(1).key }] },
    { entries: [call(1), call(104)] },
    { entries: [note(1), { ...call(2), revision: 1 }] },
    { entries: Array.from({ length: 65 }, (_, i) => call(i + 1)) }
  ]) {
    assert.equal(workingSteps({ ...page(call(1)), ...change }, target), undefined)
  }
  const foreign = call(1)
  foreign.payload.sessionId = "foreign"
  assert.equal(project(foreign, note(2)), undefined)
  foreign.payload.sessionId = "chat"
  foreign.payload.chatItemId = "other"
  assert.equal(project(foreign, note(2)), undefined)
})

test("attached failure status wins when a gateway completed the outer call", () => {
  const failed = call(2, "completed", "execute")
  failed.payload._meta = {
    codevisorExecution: { state: "failed", description: "Do not send this" }
  }
  assert.deepEqual(project(call(1, "completed"), failed), [
    { kind: "read", text: "Read a file" },
    { kind: "execute", text: "Tool failed", failed: true }
  ])
})

test("an agent call can be visible without identifying the agent or disclosing nested work", () => {
  const agent = call(1, "in_progress", "agent")
  agent.payload._meta = { codevisorSubagent: { taskId: "private-thread", continues: true } }
  const command = call(2, "in_progress", "execute")
  command.payload.parentToolCallId = agent.payload.toolCallId
  const message = note(3, "Private child")
  message.payload.parentToolCallId = agent.payload.toolCallId
  assert.deepEqual(project(agent, command, message), [{ kind: "agent", text: "Running an agent" }])
  agent.payload._meta.hidden = true
  assert.deepEqual(project(agent, command, message), [])
})

test("the server can prepend missing tool headers in first child order", () => {
  const headers = [call(2, "completed", "agent"), call(1, "completed", "agent")]
  const nested = [call(4), call(5)]
  for (const [i, child] of nested.entries())
    child.payload.parentToolCallId = headers[i].payload.toolCallId
  const data = { ...page(...headers, note(3), ...nested), previousBefore: "previous" }
  assert.deepEqual(workingSteps(data, target), [{ kind: "agent", text: "Used 2 tools" }, visible])
  data.entries.push(note(3))
  assert.equal(workingSteps(data, target), undefined)
})

test("live history starts at the third most recent note and never joins calls across a plan", () => {
  assert.deepEqual(project(call(1), note(2), call(3), note(4), note(5)), [
    visible,
    reading,
    visible,
    visible
  ])
  const plan = {
    key: "plan",
    position: 3,
    revision: 3,
    payload: { sessionUpdate: "plan_document" }
  }
  assert.deepEqual(project(note(1), call(2), plan, call(4)), [reading])
})
