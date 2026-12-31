import assert from "node:assert/strict"
import { test } from "node:test"

import { subagentThread } from "./subagent-thread.mjs"

function turn(id, ...entries) {
  const item = { id, role: "assistant", sessionId: "session", hasDetails: true, revision: 3 }
  return { item, entries }
}

function entry(position, key, fields) {
  const revision = position + 1
  const payload = { statePosition: position, stateRevision: revision, ...fields }
  return { key, position, revision, payload }
}

function tool(position, toolCallId, fields) {
  return entry(position, "tool:" + toolCallId, {
    sessionUpdate: "tool_call",
    toolCallId,
    isSnapshot: true,
    kind: "read",
    title: "Read Sidebar.swift",
    status: "completed",
    ...fields
  })
}

function agent(position = 1, id = "spawn", fields) {
  return tool(position, id, {
    kind: "agent",
    title: "Agent: Check layout",
    rawInput: {},
    ...fields
  })
}

function task(taskId, continues) {
  const codevisorSubagent = { taskId }
  if (continues) codevisorSubagent.continues = true
  return { codevisorSubagent }
}

function send(position, taskId, message, fields) {
  return tool(position, "send-" + position, {
    title: "Messaged agent: Check layout",
    kind: "other",
    _meta: task(taskId),
    rawInput: { message },
    ...fields
  })
}

function note(position, text, parentToolCallId = "spawn", chatItemId = "first", named = true) {
  const messageId = named ? "msg_" + position : "text:" + position
  const key = named ? "message:" + parentToolCallId + ":" + messageId : messageId
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: text.length * 2,
    revision: position + 1,
    generation: 0,
    pageCount: 1
  }
  return entry(position, key, {
    sessionUpdate: "agent_message_patch",
    text,
    messageId,
    parentToolCallId,
    chatItemId,
    offset: 0,
    totalLength: text.length,
    generation: 0,
    detailResource: { itemId: chatItemId, entryKey: key, fields: [field] }
  })
}

function open(...entries) {
  return subagentThread([turn("first", ...entries)], "first", "spawn")
}

test("Claude follow-ups precede answers appended to the original item by event position", () => {
  const spawn = agent(1, "toolu_agent", {
    rawInput: { description: "Unlisted", prompt: "Map the sidebar.", subagent_type: "Explore" },
    _meta: task("agent-1"),
    rawOutput: { text: "Unlisted" }
  })
  const read = tool(8, "toolu_read", {
    parentToolCallId: "toolu_agent",
    rawInput: { file_path: "/Users/alice/Sidebar.swift" },
    content: [{ type: "content", content: { type: "text", text: "Unlisted" } }],
    rawOutput: "Unlisted"
  })
  const turns = [
    turn(
      "first",
      spawn,
      note(4, "Looking.", "toolu_agent"),
      read,
      note(11, "It scrolls.", "toolu_agent"),
      note(21, "Yes.", "toolu_agent")
    ),
    turn("second", send(15, "agent-1", "Does it resize?"))
  ]
  const copy = structuredClone(turns)
  assert.deepEqual(subagentThread(turns, "first", "toolu_agent"), {
    title: "Check layout",
    status: "completed",
    rows: [
      { kind: "prompt", item: "first", text: "Map the sidebar." },
      { kind: "commentary", item: "first", text: "Looking." },
      {
        kind: "tool",
        item: "first",
        text: "Read Sidebar.swift",
        status: "completed",
        tool: "toolu_read"
      },
      { kind: "answer", item: "first", text: "It scrolls." },
      { kind: "prompt", item: "second", text: "Does it resize?" },
      { kind: "answer", item: "first", text: "Yes." }
    ]
  })
  assert.deepEqual(turns, copy)
})

test("Codex runs without a message split answers from live work from either chip", () => {
  const spawn = agent(3, "call_A", {
    _meta: task("thread-1"),
    rawInput: { agentPath: "/root/nested", description: "Unlisted" }
  })
  const next = agent(10, "call_B", {
    _meta: task("thread-1", true),
    title: "Agent",
    status: "in_progress"
  })
  const turns = [
    turn("first", spawn, note(5, "Grid.", "call_A")),
    turn("second", next, note(12, "Checking…", "call_B", "second", false))
  ]
  for (const [item, toolId] of [
    ["first", "call_A"],
    ["second", "call_B"]
  ]) {
    assert.deepEqual(subagentThread(turns, item, toolId), {
      title: "Check layout",
      status: "in_progress",
      rows: [
        { kind: "answer", item: "first", text: "Grid." },
        { kind: "commentary", item: "second", text: "Checking…" }
      ]
    })
  }
  assert.deepEqual(subagentThread(turns.slice(1), "second", "call_B"), {
    title: "Agent",
    status: "in_progress",
    rows: [{ kind: "commentary", item: "second", text: "Checking…" }]
  })
})

test("Muse scoped tasks join sends and resumed calls while excluding unrelated runs", () => {
  const id = "session:child"
  const turns = [
    turn(
      "first",
      send(1, id, "Too early"),
      agent(3, "spawn", { _meta: task(id) }),
      note(4, "Done."),
      send(6, "other:child", "Wrong task")
    ),
    turn(
      "second",
      send(9, id, "Continue."),
      agent(12, "spawn:2", { _meta: task(id, true), status: "failed" }),
      tool(15, "child:read", { parentToolCallId: "spawn:2", status: "cancelled" })
    )
  ]
  assert.deepEqual(subagentThread(turns, "second", "spawn:2"), {
    title: "Check layout",
    status: "failed",
    rows: [
      { kind: "answer", item: "first", text: "Done." },
      { kind: "prompt", item: "second", text: "Continue." },
      {
        kind: "tool",
        item: "second",
        tool: "child:read",
        status: "cancelled",
        text: "Read Sidebar.swift"
      }
    ]
  })
})

test("Cursor nested agents expose only direct work and scope task IDs by owner", () => {
  const nested = agent(4, "child:task", {
    parentToolCallId: "spawn",
    _meta: task("shared"),
    status: "pending",
    rawInput: { prompt: "Trace links." },
    title: "Agent: Links"
  })
  const first = turn(
    "first",
    agent(1, "spawn", { _meta: task("shared") }),
    note(3, "Checking links."),
    nested,
    note(6, "Following.", "child:task"),
    tool(7, "child:inner", { parentToolCallId: "child:task" }),
    agent(9, "sibling"),
    send(11, "shared", "Wrong parent", { parentToolCallId: "sibling" }),
    note(14, "Sibling.", "sibling"),
    note(16, "Parent.")
  )
  assert.deepEqual(subagentThread([first], "first", "spawn").rows, [
    { kind: "commentary", text: "Checking links.", item: "first" },
    { kind: "agent", text: "Links", status: "pending", item: "first", tool: "child:task" },
    { kind: "answer", text: "Parent.", item: "first" }
  ])
  assert.deepEqual(subagentThread([first], "first", "child:task"), {
    title: "Links",
    status: "pending",
    rows: [
      { kind: "prompt", item: "first", text: "Trace links." },
      { kind: "commentary", item: "first", text: "Following." },
      {
        kind: "tool",
        item: "first",
        text: "Read Sidebar.swift",
        status: "completed",
        tool: "child:inner"
      }
    ]
  })
})

test("a continuation carries only its explicit message and ends the preceding run", () => {
  const first = agent(1, "spawn", { _meta: task("a"), rawInput: { prompt: "First" } })
  const next = agent(7, "again", {
    _meta: task("a", true),
    rawInput: { message: "Second", prompt: "First" },
    status: "cancelled"
  })
  assert.deepEqual(open(first, note(4, "One"), next, note(8, "Two", "again")), {
    title: "Check layout",
    status: "cancelled",
    rows: [
      { kind: "prompt", item: "first", text: "First" },
      { kind: "answer", item: "first", text: "One" },
      { kind: "prompt", item: "first", text: "Second" },
      { kind: "answer", item: "first", text: "Two" }
    ]
  })
})

test("only the selected public item and exact call identify a run", () => {
  const first = turn("first", agent(), note(2, "First"))
  const second = turn("second", agent(4, "spawn"), note(5, "Second", "spawn", "second"))
  const turns = [first, second]
  assert.deepEqual(subagentThread(turns, "second", "spawn").rows, [
    { kind: "answer", item: "second", text: "Second" }
  ])
  assert.equal(subagentThread(turns, "First", "spawn"), undefined)
  assert.equal(subagentThread(turns, "first", "Spawn"), undefined)
  assert.equal(subagentThread([first, first], "first", "spawn"), undefined)
  for (const fields of [
    { private: true },
    { role: "user" },
    { origin: "event" },
    { hasDetails: false }
  ]) {
    const item = { ...first.item, ...fields }
    assert.equal(subagentThread([{ ...first, item }, second], "first", "spawn"), undefined)
  }
})

test("non-agents, malformed snapshots, ambiguous identities and unstarted calls cannot open", () => {
  for (const fields of [
    { kind: "other" },
    { status: "done" },
    { rawInput: undefined },
    { rawInput: [] },
    { isSnapshot: false },
    { sessionUpdate: "tool_call_update" },
    { chatItemId: "other" },
    { sessionId: "other" },
    { stateRevision: 8 },
    { statePosition: 0 },
    { partial: true },
    { parentToolCallId: "spawn" },
    { parentToolCallId: "unknown" },
    { parentToolUseId: "extra" },
    { _meta: task(" ") },
    { _meta: { codevisorSubagent: { taskId: "a", continues: "true" } } },
    { meta: task("a") },
    { _meta: { ...task("a"), private: true } },
    { _meta: { codevisorSubagent: { taskId: "a", hidden: true } } }
  ])
    assert.equal(open(agent(1, "spawn", fields)), undefined, JSON.stringify(fields))

  assert.equal(open({ ...agent(), key: "tool:alias" }), undefined)
  assert.equal(open(agent(), { ...tool(3, "spawn"), key: "tool:alias", hidden: true }), undefined)
})

test("unverified ancestors cannot establish a nested agent or contribute its descendants", () => {
  const child = agent(4, "inner", { parentToolCallId: "spawn" })
  for (const parent of [
    tool(1, "spawn"),
    { ...agent(), hidden: true },
    agent(1, "spawn", { private: true })
  ]) {
    const turns = [turn("first", parent, child, note(6, "Child", "inner"))]
    assert.equal(subagentThread(turns, "first", "inner"), undefined)
  }
})

test("only complete, owned, public child text can become an answer", () => {
  const good = note(4, "Line one\nLine two 🐝")
  good.payload.phase = "commentary"
  assert.deepEqual(open(agent(), good).rows, [
    { kind: "answer", text: "Line one\nLine two 🐝", item: "first" }
  ])
  for (const fields of [
    { phase: "analysis" },
    { type: "reasoning" },
    { isThought: true },
    { textAbbreviated: true },
    { channel: "thinking" },
    { role: "user" },
    { audience: ["assistant"] },
    { isIncomplete: true },
    { parentToolCallId: "other" },
    { sessionUpdate: "agent_thought_chunk" },
    { metadata: { sensitive: true } },
    { offset: 1 },
    { totalLength: 3 },
    { text: "Line" },
    { messageId: "mismatch" },
    { generation: 1 },
    { stateRevision: 6 },
    { chatItemId: "another" },
    { detailResource: undefined },
    { _meta: task("child") }
  ]) {
    const bad = { ...good, payload: { ...good.payload, ...fields } }
    assert.deepEqual(open(agent(), bad).rows, [], JSON.stringify(fields))
  }
  assert.deepEqual(open(agent(), { ...good, key: "message::msg_4" }).rows, [])
  for (const fields of [
    { redacted: true },
    { revision: 7 },
    { generation: 2 },
    { pageCount: 0 },
    { pageCount: 3 },
    { encoding: "json" },
    { sizeBytes: 2 }
  ]) {
    const bad = structuredClone(good)
    Object.assign(bad.payload.detailResource.fields[0], fields)
    assert.deepEqual(open(agent(), bad).rows, [])
  }
})

test("restricted sources, private strings and hidden markup never become display fields", () => {
  for (const text of [
    "SECRET",
    "SECRET_KEY",
    "Thought: plan",
    "private-only",
    "token=example",
    "sk-demo-value",
    "Bearer abc",
    "Read /Users/private/config",
    "<think>plan</think>",
    "<thoughts>plan</thoughts>",
    "A partial answer (response truncated)",
    "&lt;codevisor-quote>",
    "<codevi**sor-hidden>",
    "bad\u202Evalue"
  ]) {
    const spawn = agent(1, "spawn", { title: text, rawInput: { prompt: text }, _meta: task("a") })
    const read = tool(5, "read", { title: text, parentToolCallId: "spawn" })
    assert.deepEqual(
      open(spawn, send(3, "a", text), read, note(7, text)),
      {
        title: "Agent",
        status: "completed",
        rows: []
      },
      text
    )
  }
})

test("a hidden continuation or unowned send cannot contribute work or change status", () => {
  const spawn = agent(1, "spawn", { _meta: task("a") })
  const hidden = agent(3, "again", { _meta: task("a", true), hidden: true, status: "failed" })
  const direct = { parentToolCallId: "spawn" }
  const turns = [
    turn(
      "first",
      spawn,
      hidden,
      note(4, "Later", "again"),
      send(6, "a", "Blocked", { rawInput: { private: true, message: "Blocked" } }),
      send(8, "a", "Blocked", { _meta: undefined }),
      tool(9, "think", { ...direct, kind: "think" }),
      tool(10, "private", { ...direct, metadata: { hidden: true } }),
      tool(11, "stale", { ...direct, stateRevision: 4 })
    ),
    turn("second", send(14, "a", "Elsewhere"))
  ]
  turns[1].item.sessionId = "different"
  assert.deepEqual(subagentThread(turns, "first", "spawn"), {
    title: "Check layout",
    status: "completed",
    rows: []
  })
})

test("later work requires an unambiguous earlier run with no local shadow", () => {
  const first = turn("first", agent(1, "spawn", { _meta: task("a") }))
  const follow = turn("second", send(4, "a", "Where?"))
  const reply = turn("third", note(9, "Here.", "spawn", "third"))
  const prompt = { kind: "prompt", item: "second", text: "Where?" }
  const rows = (...turns) => subagentThread([first, follow, ...turns], "first", "spawn").rows
  assert.deepEqual(rows(reply), [prompt, { kind: "answer", item: "third", text: "Here." }])
  assert.deepEqual(rows(turn("other", agent(6, "spawn")), reply), [prompt])
  assert.deepEqual(rows(turn("other", tool(6, "spawn")), reply), [prompt])
  reply.entries.unshift({ ...agent(7, "spawn"), hidden: true })
  assert.deepEqual(rows(reply), [prompt])
})

test("a hydrated multiblock child message requires exact resource ownership and length", () => {
  const text = "Page 🐝 ".repeat(3200).trim()
  const answer = note(4, text)
  const resource = answer.payload.detailResource
  resource.fields[0].pageCount = 4
  assert.deepEqual(open(agent(), answer).rows, [{ kind: "answer", item: "first", text }])
  for (const fields of [
    { itemId: "other" },
    { entryKey: "message:other:msg_4" },
    { metadata: { private: true } },
    { fields: [...resource.fields, ...resource.fields] }
  ]) {
    const copy = structuredClone(answer)
    Object.assign(copy.payload.detailResource, fields)
    assert.deepEqual(open(agent(), copy).rows, [])
  }
})

test("output resources cannot supply input, titles or metadata from previews", () => {
  const field = { name: "rawOutput", sizeBytes: 40000, revision: 2, encoding: "json", pageCount: 5 }
  const detailResource = { itemId: "first", entryKey: "tool:spawn", fields: [field] }
  const spawn = agent(1, "spawn", { detailResource, rawInput: { prompt: "Compare." } })
  assert.deepEqual(open(spawn).rows, [{ kind: "prompt", item: "first", text: "Compare." }])
  for (const fields of [
    { name: "rawInput" },
    { name: "title" },
    { name: "_meta" },
    { private: true },
    { revision: 9 }
  ]) {
    const copy = structuredClone(spawn)
    Object.assign(copy.payload.detailResource.fields[0], fields)
    assert.equal(open(copy), undefined)
  }
})

test("an external JSON input header can offer an agent without revealing a preview", () => {
  const field = { name: "rawInput", revision: 2, encoding: "json", sizeBytes: 20000, pageCount: 3 }
  const detailResource = { itemId: "first", entryKey: "tool:spawn", fields: [field] }
  const header = agent(1, "spawn", { detailResource })
  assert.deepEqual(open(header), { title: "Check layout", status: "completed", rows: [] })
  field.encoding = "text"
  assert.equal(open(header), undefined)
})

test("a repeated run ID cannot inject another instruction or impersonate a send", () => {
  const _meta = task("thread")
  const turns = [
    turn("first", agent(1, "spawn", { _meta }), note(2, "Working.")),
    turn("second", agent(4, "spawn", { _meta, rawInput: { message: "Repeated" } })),
    turn("third", tool(6, "spawn", { kind: "other", _meta, rawInput: { message: "Alias" } })),
    turn("fourth", note(8, "Ambiguous", "spawn", "fourth"))
  ]
  assert.deepEqual(subagentThread(turns, "first", "spawn").rows, [
    { kind: "answer", item: "first", text: "Working." }
  ])
})
