import assert from "node:assert/strict"
import { test } from "node:test"

import { subagentDetails } from "./subagent-details.mjs"

const item = { sessionId: "chat", id: "turn", role: "assistant", revision: 9 }
const cursor = 300
const root = "sessions/chat/transcript/turn"
const latest = root + "/details?after=latest"
const task = { codevisorSubagent: { taskId: "thread:42" } }

function page(entries, extra) {
  return { itemId: item.id, revision: item.revision, eventCursor: cursor, entries, ...extra }
}

function fixture(routes) {
  const requests = []
  const read = async (path) => {
    requests.push(path)
    assert.ok(Object.hasOwn(routes, path), path)
    return routes[path]
  }
  return { requests, load: () => subagentDetails(read, item, cursor) }
}

function load(...entries) {
  return fixture({ [latest]: page(entries) }).load()
}

function call(position, toolCallId, fields) {
  const revision = position + 10
  return {
    key: "tool:" + toolCallId,
    position,
    revision,
    payload: {
      sessionUpdate: "tool_call",
      toolCallId,
      title: "Agent: Check pagination",
      kind: "agent",
      status: "completed",
      statePosition: position,
      stateRevision: revision,
      isSnapshot: true,
      rawInput: { prompt: "Check pagination" },
      ...fields
    }
  }
}

function note(position, parentToolCallId = "run", text = "Answer", messageId = "answer") {
  const revision = position + 3
  const key = messageId ? "message:" + parentToolCallId + ":" + messageId : "text:" + position
  const field = {
    name: "text",
    encoding: "text",
    revision,
    generation: 1,
    sizeBytes: text.length * 2,
    pageCount: Math.ceil(text.length / 8192)
  }
  return {
    key,
    position,
    revision,
    payload: {
      sessionUpdate: "agent_message_patch",
      parentToolCallId,
      chatItemId: item.id,
      messageId: messageId || key,
      phase: "final",
      statePosition: position,
      stateRevision: revision,
      text: text.slice(0, 24000),
      offset: 0,
      totalLength: text.length,
      generation: 1,
      detailResource: { itemId: item.id, entryKey: key, fields: [field] }
    }
  }
}

function header(entry) {
  const { rawInput: _input, _meta, ...payload } = entry.payload
  return { ...entry, payload: { ...payload, title: payload.title.slice(0, 512) } }
}

test("reconciles repeated parent headers in child order with complete older snapshots", async () => {
  const a = call(1, "a", { title: "A".repeat(700), _meta: task })
  const b = call(2, "b")
  const first = note(3, "a", "Checking", "")
  const second = note(4, "b")
  const third = note(5, "a")
  const { requests, load: readPages } = fixture({
    [latest]: page([header(b), header(a), second, third], { previousBefore: "middle+/" }),
    [root + "/details?after=middle%2B%2F"]: page([header(a), first], {
      previousBefore: "old",
      nextAfter: "newer"
    }),
    [root + "/details?after=old"]: page([a, b], { nextAfter: "forward" })
  })
  assert.deepEqual(await readPages(), [a, b, first, second, third])
  assert.deepEqual(requests, [
    latest,
    root + "/details?after=middle%2B%2F",
    root + "/details?after=old"
  ])
})

test("retains Claude prompts, Muse sends, Codex continuations and nested summaries only", async () => {
  const spawn = call(1, "toolu_agent", {
    _meta: task,
    rawInput: { prompt: "Inspect", description: "Audit", subagent_type: "Explore" }
  })
  const summary = call(2, "read", {
    parentToolCallId: "toolu_agent",
    kind: "read",
    title: "Read file",
    rawInput: { path: "/private/file" },
    content: ["output"],
    rawOutput: "result"
  })
  const send = call(3, "follow", {
    kind: "other",
    title: "Messaged agent: Audit",
    _meta: task,
    rawInput: { message: "What changed?", to: "thread:42" }
  })
  const resume = call(4, "resume", {
    _meta: { codevisorSubagent: { taskId: "thread:42", continues: true } },
    rawInput: {},
    status: "in_progress"
  })
  const nested = call(5, "child", { parentToolCallId: "resume" })
  const unrelated = call(6, "other", { kind: "other", rawInput: { message: "Unlinked" } })
  const { rawInput: _input, content: _content, rawOutput: _output, ...fields } = summary.payload
  assert.deepEqual(await load(spawn, summary, send, resume, nested, unrelated), [
    spawn,
    { ...summary, payload: fields },
    { ...send, payload: { ...send.payload, rawInput: { message: "What changed?" } } },
    resume,
    nested
  ])
})

test("omits unrelated updates, parent text and flagged or incomplete nested messages", async () => {
  const entries = [
    { sessionUpdate: "plan_document" },
    { sessionUpdate: "agent_thought_chunk" },
    { sessionUpdate: "agent_message_chunk" },
    { parentToolCallId: undefined },
    { phase: "analysis" },
    { _meta: { hidden: true } },
    { visibility: "private" },
    { channel: "reasoning" },
    { textAbbreviated: true },
    { isThought: true },
    { partial: true },
    { offset: 2 },
    { totalLength: 8 },
    { messageId: "wrong" },
    { detailResource: undefined },
    { audience: ["assistant"] },
    { text: "<think>", totalLength: 7 }
  ].map((fields, index) => {
    const entry = note(index + 1, "run", "Answer", "m" + index)
    Object.assign(entry.payload, fields)
    return entry
  })
  const hidden = { ...note(20), private: true }
  const field = note(21, "run", "Answer", "hidden-field")
  field.payload.detailResource.fields[0].hidden = true
  const wrongSize = note(22, "run", "Answer", "wrong-size")
  wrongSize.payload.detailResource.fields[0].sizeBytes++
  assert.deepEqual(await load(...entries, hidden, field, wrongSize), [])
})

test("never reads private, unrelated or non-prompt tool bodies", async () => {
  const agent = call(1, "agent", { _meta: { private: true } })
  const hidden = call(2, "other", { rawInput: { hidden: true, prompt: "Skip" } })
  const summary = call(3, "shell", { title: "Run tests", kind: "execute", parentToolCallId: "run" })
  delete summary.payload.rawInput
  const tool = structuredClone(summary)
  tool.payload.detailResource = {
    itemId: item.id,
    entryKey: tool.key,
    fields: ["rawInput", "rawOutput"].map((name) => ({
      name,
      revision: 3,
      sizeBytes: 99999,
      encoding: "json"
    }))
  }
  const message = note(4, "run", "x".repeat(30000))
  message.payload._meta = { isPrivate: true }
  assert.deepEqual(await load(agent, hidden, tool, message), [summary])
})

test("a hidden parent blocks descendants without blocking work from an earlier turn", async () => {
  const hidden = call(1, "hidden", { _meta: { is_private: true } })
  const nested = call(2, "nested", { parentToolCallId: "hidden" })
  const long = note(3, "nested", "a".repeat(25000))
  const previous = note(4, "earlier-run", "The change is ready.")
  const thought = call(5, "thinking", { kind: "think", parentToolCallId: "earlier-run" })
  const flagged = call(6, "read", {
    kind: "read",
    rawInput: { private: true },
    parentToolCallId: "earlier-run"
  })
  assert.deepEqual(await load(hidden, nested, long, previous, thought, flagged), [previous])
})

test("suppresses private labels, disguised thought tags, clipped text and hidden metadata", async () => {
  for (const text of [
    "Thinking: draft",
    "Internal only",
    "Text … (response truncated)",
    "&#60;analysis>draft",
    "&lt;codevisor-hidden>",
    "<th**ink>idea",
    "Answer\u202e"
  ])
    assert.deepEqual(await load(note(1, "run", text)), [])
  for (const fields of [
    { type: "agent_thought_chunk" },
    { _meta: { is_thinking: true } },
    { metadata: { text_abbreviated: true } },
    { textResource: {} }
  ]) {
    const entry = note(1)
    Object.assign(entry.payload, fields)
    assert.deepEqual(await load(entry), [])
  }
})

function chunks(key, name, revision, encoding, parts) {
  const url = root + "/body?key=" + encodeURIComponent(key) + "&field=" + name + "&position="
  return Object.fromEntries(
    parts.map((text, position) => {
      const block = { text, revision, position, encoding }
      if (position + 1 < parts.length) block.nextPosition = position + 1
      return [url + position, block]
    })
  )
}

function longMessage(tail = "Done") {
  const parts = ["x".repeat(8191), "🌗" + "y".repeat(8190), "z".repeat(7616) + "🌗" + tail]
  const text = parts.join("")
  const entry = note(7, "run", text, "雪&more")
  entry.payload.text = text.slice(0, 23999)
  return {
    entry,
    text,
    routes: {
      [latest]: page([entry]),
      ...chunks(entry.key, "text", 1, "text", parts)
    }
  }
}

test("hydrates UTF-16 text by generation across surrogate-safe block and preview boundaries", async () => {
  const { entry, text, routes } = longMessage()
  const { requests, load: readBody } = fixture(routes)
  assert.deepEqual(await readBody(), [{ ...entry, payload: { ...entry.payload, text } }])
  assert.equal(entry.payload.text.length, 23999)
  assert.equal(requests.length, 4)
  assert.equal(
    requests[1],
    root + "/body?key=message%3Arun%3A%E9%9B%AA%26more&field=text&position=0"
  )
  assert.deepEqual(await fixture(longMessage("<analysis>hidden").routes).load(), [])
})

test("reads only a known agent's external JSON input at its own revision", async () => {
  const agent = call(1, "spawn")
  const first = '{"prompt":"' + "x".repeat(8181)
  const parts = [first, "雪".repeat(4000) + '","extra":true}']
  const field = {
    name: "rawInput",
    encoding: "json",
    revision: 2,
    sizeBytes: Buffer.byteLength(parts.join("")),
    pageCount: 2
  }
  const stored = structuredClone(agent)
  delete stored.payload.rawInput
  stored.payload.detailResource = {
    itemId: item.id,
    entryKey: agent.key,
    fields: [field, { ...field, name: "rawOutput" }]
  }
  const routes = { [latest]: page([stored]), ...chunks(agent.key, "rawInput", 2, "json", parts) }
  agent.payload.rawInput.prompt = "x".repeat(8181) + "雪".repeat(4000)
  assert.deepEqual(await fixture(routes).load(), [agent])
  const last = Object.values(routes).at(-1)
  last.text = last.text.slice(0, -1) + "!"
  await assert.rejects(fixture(routes).load(), { message: "Subagent details changed" })
})

test("accepts a complete unphased snapshot and reads no output or attachment data", async () => {
  const entry = note(2, "run", "Checking the layout", "")
  delete entry.payload.phase
  const field = entry.payload.detailResource.fields[0]
  delete field.pageCount
  field.generation = 0
  entry.payload.generation = 0
  const input = structuredClone(entry)
  input.payload.attachments = [{ name: "file" }]
  input.payload.detailResource.fields[0].extra = "unrelated"
  const read = async (path) => {
    assert.equal(path, latest)
    return page([input])
  }
  assert.deepEqual(
    await subagentDetails(read, { id: "turn", sessionId: "chat", revision: 9 }, cursor),
    [entry]
  )
})

test("accepts a full window of children in addition to its repeated header", async () => {
  const agent = call(1, "run")
  const children = Array.from({ length: 32 }, (_, i) => note(i + 2, "run", "Step", "step-" + i))
  const routes = {
    [latest]: page([header(agent), ...children], { previousBefore: "earlier" }),
    [root + "/details?after=earlier"]: page([agent], { nextAfter: "newer" })
  }
  assert.deepEqual(await fixture(routes).load(), [agent, ...children])
})

test("rejects drift on older pages, changed headers, repeated cursors and empty continuations", async () => {
  const agent = call(1, "run")
  const recent = page([header(agent), note(2)], { previousBefore: "older" })
  const changed = call(1, "run", { status: "failed" })
  for (const older of [
    page([agent], { revision: 10 }),
    page([agent], { eventCursor: 301 }),
    page([agent], { itemId: "another" }),
    page([agent], { sessionId: "different" }),
    page([agent], { previousBefore: "older" }),
    page([]),
    page([changed]),
    page([call(3, "late")]),
    page([note(2)])
  ]) {
    await assert.rejects(
      fixture({ [latest]: recent, [root + "/details?after=older"]: older }).load(),
      /changed/
    )
  }
})

test("rejects conflicting ownership, snapshot versions, duplicate keys and positions", async () => {
  const agent = call(1, "a")
  for (const entries of [
    [agent, call(1, "b")],
    [agent, call(2, "a")],
    [call(2, "b"), agent],
    [call(300, "a")],
    [call(-1, "a")],
    [call(1, "a", { isSnapshot: false })],
    [call(1, "a", { chatItemId: "other" })],
    [call(1, "a", { stateRevision: 4 })],
    [call(1, "a", { statePosition: 5 })],
    [{ ...agent, key: "tool:b" }],
    [{ ...agent, sessionId: "other" }]
  ])
    await assert.rejects(load(...entries), /changed/)
})

test("rejects changed bodies instead of returning previews or partial history", async () => {
  for (const amendment of [
    { revision: 10 },
    { position: 1 },
    { nextPosition: 0 },
    { encoding: "json" },
    { nextPosition: undefined },
    { text: "y".repeat(8191) },
    { private: true },
    { itemId: "another" }
  ]) {
    const { routes } = longMessage()
    Object.assign(Object.values(routes)[1], amendment)
    await assert.rejects(fixture(routes).load(), /changed/)
  }
})

test("does not accept a changed resource, generation or incomplete final block", async () => {
  for (const change of [{ entryKey: "text:2" }, { itemId: "another" }]) {
    const entry = note(1)
    Object.assign(entry.payload.detailResource, change)
    await assert.rejects(load(entry), /changed/)
  }
  for (const change of [{ revision: 3 }, { generation: 2 }]) {
    const entry = note(1)
    Object.assign(entry.payload.detailResource.fields[0], change)
    await assert.rejects(load(entry), /changed/)
  }
  const { routes } = longMessage()
  const last = Object.values(routes).at(-1)
  last.text = last.text.slice(0, -1)
  await assert.rejects(fixture(routes).load(), /changed/)
})

test("accepts empty details but rejects forward, oversize or restricted latest pages", async () => {
  assert.deepEqual(await load(), [])
  for (const latestPage of [
    page([], { nextAfter: "newer" }),
    page([], { previousBefore: "older" }),
    page([call(1, "agent")], { private: true }),
    page(Array.from({ length: 33 }, (_, index) => call(index + 1, "tool-" + index)))
  ])
    await assert.rejects(fixture({ [latest]: latestPage }).load(), /changed/)
})

test("stops even when each detail page advertises a fresh earlier cursor", async () => {
  let count = 0
  const read = async () => {
    count++
    assert.ok(count <= 64)
    return page([call(200 - count, "run-" + count)], { previousBefore: "older-" + count })
  }
  await assert.rejects(subagentDetails(read, item, cursor), /changed/)
  assert.equal(count, 64)
})
