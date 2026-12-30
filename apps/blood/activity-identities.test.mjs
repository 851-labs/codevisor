import assert from "node:assert/strict"
import { test } from "node:test"

import { readActivity } from "./activity.mjs"

const route = "work:chat:turn:17"
const reply = { route: "chat", ok: true, lines: [{ user: false, detail: route }] }
const content = [{ type: "content", content: { type: "text", text: "Basil" } }]
const summary = { kind: "read", text: "Read a file", failed: false, labels: [] }

function call(position, toolCallId, fields) {
  const payload = {
    sessionUpdate: "tool_call",
    kind: "read",
    title: "Read a file",
    status: "completed",
    toolCallId,
    ...fields
  }
  return { position, payload }
}

function page(entries, fields) {
  return () => ({ itemId: "turn", revision: 17, entries, ...fields })
}

function read(entries, key = route, fields) {
  return readActivity(key, reply, page(entries, fields), { includeToolIds: true })
}

test("only an explicit opt-in adds a standalone ID and preserves the original result", async () => {
  const id = "Call_1-".padEnd(128, "a")
  const entry = call(3, id, {
    title: "Read plants.txt",
    content,
    isSnapshot: true,
    statePosition: 3,
    stateRevision: 12,
    annotations: { audience: ["user"] }
  })
  const entries = [{ ...entry, key: "tool:" + id, revision: 12 }]
  const original = await readActivity(route, reply, page(entries))
  const result = original.steps[0].result
  assert.match(result, /^work:chat:turn:17:3:[a-f0-9]{64}$/)
  const step = { ...summary, text: "Read plants.txt", result }
  const expected = { route, ok: true, steps: [step], truncated: false }
  assert.equal(JSON.stringify(original), JSON.stringify(expected))
  for (const includeToolIds of [false, "true", 1]) {
    const activity = await readActivity(route, reply, page(entries), { includeToolIds })
    assert.equal(JSON.stringify(activity), JSON.stringify(expected))
  }

  assert.deepEqual((await read(entries)).steps, [{ ...step, tool_id: id }])
  assert.deepEqual(await read(entries, result), {
    route: result,
    ok: true,
    output: "Basil",
    truncated: false
  })
  const missing = { ...entries[0], payload: { ...entry.payload, content: [] } }
  await assert.rejects(read([missing], result), /no longer available/)
})

test("grouped IDs follow their labels across skipped calls, repeated titles and missing output", async () => {
  const entries = [
    call(0, "first", { title: "Read plants.txt", content }),
    call(1, "hidden", { title: "<codevisor-hidden>" }),
    call(2, "second", { title: "Read plants.txt", status: "failed" }),
    call(3, "last", { kind: "edit", title: "Edit notes", status: "pending" })
  ]
  const { steps } = await read(entries)
  const result = steps[0].labels[0].result
  assert.match(result, /^work:chat:turn:17:0:[a-f0-9]{64}$/)
  assert.deepEqual(steps, [
    {
      kind: "read",
      text: "Read 2 files and edited a file",
      failed: true,
      labels: [
        { text: "Read plants.txt", failed: false, result, tool_id: "first" },
        { text: "Read plants.txt", failed: true, tool_id: "second" },
        { text: "Edit notes", failed: false, kind: "edit", tool_id: "last" }
      ]
    }
  ])
})

test("a call without output keeps its ID exactly where the action is displayed", async () => {
  const suppressed = call(0, "read", { content: [] })
  assert.deepEqual((await read([suppressed])).steps, [{ ...summary, tool_id: "read" }])

  const labeled = call(0, "notes", { title: "Read notes.txt", rawOutput: content })
  const label = { text: "Read notes.txt", failed: false, tool_id: "notes" }
  assert.deepEqual((await read([labeled])).steps, [{ ...summary, labels: [label] }])

  const standalone = call(0, "skills", { title: "codevisor.skills" })
  assert.deepEqual((await read([standalone])).steps, [
    { ...summary, kind: "integration", text: "Listed skills", icon: "book", tool_id: "skills" }
  ])
})

test("private or nested activity never supplies an ID, even with a public title", async () => {
  for (const fields of [
    { hidden: true },
    { visibility: "private" },
    { annotations: { audience: ["assistant"] } },
    { _meta: { private: true } },
    { metadata: { isHidden: true } },
    { metadata: { _meta: { private: true } } },
    { meta: { redacted: true } },
    { parentToolCallId: "parent" },
    { parent_tool_call_id: "parent" },
    { meta: { codevisorSubagent: { taskId: "child" } } },
    { _meta: { parentToolUseId: "parent" } },
    { sentByAgentId: "helper" },
    { origin: "event" },
    { phase: "analysis" },
    { partial: true },
    { truncated: true },
    { meta: { isPartial: true } },
    { isTruncated: true },
    { isSnapshot: false }
  ]) {
    const entry = call(0, "private")
    assert.deepEqual(
      (await read([{ ...entry, ...fields }])).steps,
      [summary],
      JSON.stringify(fields)
    )
    assert.deepEqual(
      (await read([call(0, "private", fields)])).steps,
      [summary],
      JSON.stringify(fields)
    )
  }
  assert.deepEqual((await read([call(0, "private")], route, { hidden: true })).steps, [summary])
})

test("a tool ID on public commentary never turns the note into a tool action", async () => {
  const payload = {
    sessionUpdate: "agent_message_patch",
    chatItemId: "turn",
    phase: "commentary",
    toolCallId: "note",
    offset: 0,
    text: "Reading.",
    totalLength: 8
  }
  const { steps } = await read([{ position: 0, payload }, call(1, "read")])
  assert.deepEqual(steps, [
    { kind: "commentary", text: "Reading." },
    { ...summary, tool_id: "read" }
  ])
})

test("ambiguous IDs are withheld across the full page before filtering and truncation", async () => {
  for (const other of [
    call(1, "same", { title: "" }),
    call(1, "same", { sessionUpdate: "tool_call_update" }),
    { ...call(1, "other", { title: "" }), key: "tool:same" }
  ]) {
    const { steps } = await read([call(0, "same", { content }), other])
    assert.deepEqual(steps, [summary])
  }

  const entries = Array.from({ length: 65 }, (_, i) => call(i, "call-" + i))
  entries[0] = call(0, "call-64")
  entries[2] = call(2, "call-1")
  const { steps, truncated } = await read(entries)
  assert.equal(truncated, true)
  const labels = steps[0].labels
  assert.equal(labels.length, 64)
  assert.deepEqual(labels.slice(0, 3), [
    { text: "Read a file", failed: false },
    { text: "Read a file", failed: false },
    { text: "Read a file", failed: false, tool_id: "call-3" }
  ])
  assert.deepEqual(labels.at(-1), { text: "Read a file", failed: false })
})

test("only a valid payload toolCallId can identify a top-level tool call", async () => {
  for (const id of [null, 1, "", " bad", "bad\nid", "../bad", "x".repeat(129), "x".repeat(513)]) {
    assert.deepEqual((await read([call(0, id)])).steps, [summary])
  }
  const nested = { toolCallId: "nested" }
  const entry = call(0, undefined, { rawInput: nested, rawOutput: nested, _meta: nested })
  assert.deepEqual((await read([{ ...entry, key: "tool:derived" }])).steps, [summary])

  const opaque = [call(0, "call:🌱", { content })]
  const [step] = (await read(opaque)).steps
  assert.equal(Object.hasOwn(step, "tool_id"), false)
  assert.match(step.result, /^work:chat:turn:17:0:[a-f0-9]{64}$/)
  assert.equal((await read(opaque, step.result)).output, "Basil")
})

test("inconsistent keys and snapshot coordinates cannot identify a call without output", async () => {
  const entry = call(3, "read")
  for (const invalid of [
    { ...entry, key: "tool:other" },
    { ...entry, revision: -1 },
    { ...entry, revision: 1.5 },
    call(3, "read", { statePosition: 4 }),
    call(3, "read", { stateRevision: 1 }),
    { ...call(3, "read", { stateRevision: 1 }), revision: 2 },
    call(3, "read", { offset: 1, totalLength: 2 }),
    call(3, "read", { textResource: {} }),
    call(3, "read", { detailResource: { entryKey: "tool:other" } })
  ]) {
    assert.deepEqual((await read([invalid])).steps, [summary])
  }
})
