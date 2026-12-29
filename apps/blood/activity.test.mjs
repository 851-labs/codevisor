import assert from "node:assert/strict"
import { test } from "node:test"

import { activityTarget, readActivity } from "./activity.mjs"
import { conversation } from "./conversation.mjs"

const session = {
  id: "chat",
  serverId: "server",
  projectId: "p",
  workspaceId: "w",
  createdAt: "start"
}
const item = {
  id: "turn",
  sessionId: "chat",
  text: "Done",
  role: "assistant",
  isGenerating: false,
  hasDetails: true,
  revision: 17
}
const page = (items) => conversation(session, { session, items })
const key = "work:chat:turn:17"
const data = { itemId: "turn", revision: 17 }
const note = {
  sessionUpdate: "agent_message_patch",
  phase: "commentary",
  offset: 0,
  text: "Reading.",
  totalLength: 8,
  chatItemId: "turn"
}
const tool = {
  sessionUpdate: "tool_call",
  kind: "read",
  title: "Read plants.txt",
  status: "completed",
  rawInput: "input",
  rawOutput: "output",
  content: ["body"]
}

test("only a displayed assistant message with deferred details gets a disclosure", () => {
  assert.equal(page([item]).lines[0].detail, key)
  for (const patch of [
    { role: "user" },
    { id: "a/b" },
    { revision: -1 },
    { revision: 0.5 },
    { hasDetails: false }
  ])
    assert.equal(page([{ ...item, ...patch }]).lines[0].detail, undefined)
  assert.equal(page([{ ...item, phase: "analysis" }]).lines.length, 0)
})

test("earlier activity is bounded to public commentary and tool summaries in order", async () => {
  const entries = [
    note,
    { ...note, phase: undefined },
    { ...note, phase: "analysis" },
    { ...note, origin: "private" },
    { ...note, offset: 1 },
    { sessionUpdate: "agent_thought_chunk", text: "private" },
    tool,
    { ...tool, title: "bad\ntitle" },
    { ...tool, status: "failed", kind: "commentary" }
  ].map((payload, position) => ({ position, payload }))
  const result = await readActivity(key, page([item]), (path) => {
    assert.equal(path, "sessions/chat/transcript/turn/details?after=latest")
    return { ...data, entries }
  })
  assert.deepEqual(result.steps, [
    { kind: "commentary", text: "Reading." },
    {
      kind: "read",
      text: "Read a file and ran a tool",
      failed: true,
      labels: [
        { text: tool.title, failed: false },
        { text: tool.title, failed: true, kind: "other" }
      ]
    }
  ])
  assert.equal(result.truncated, false)
})

test("a lone call without public content keeps its summary and original label", async () => {
  const payload = { ...tool, toolCallId: "read", content: [] }
  const entries = [{ position: 0, payload }]
  const result = await readActivity(key, page([item]), () => ({ ...data, entries }))
  assert.deepEqual(result.steps, [
    {
      kind: "read",
      text: "Read a file",
      failed: false,
      labels: [{ text: "Read plants.txt", failed: false }]
    }
  ])
})

test("invalid requests, duplicate IDs and replaced turns fail before loading", async () => {
  for (const value of [
    "work:chat:turn:0:extra",
    "work:chat:../turn:1",
    "work:chat:turn:01",
    "work::turn:1",
    "work:chat:turn:9007199254740992"
  ])
    assert.throws(() => activityTarget(value))
  for (const items of [
    [],
    [item, item],
    [{ ...item, revision: 18 }],
    [{ ...item, role: "user" }]
  ]) {
    await assert.rejects(readActivity(key, page(items), assert.fail), /no longer available/)
  }
})

test("activity targets accept only canonical positions and full lowercase digests", async () => {
  const digest = "ab09".repeat(16)
  const target = { chat: "chat", id: "turn", revision: 17 }
  assert.deepEqual(activityTarget(key), target)
  for (const position of [0, Number.MAX_SAFE_INTEGER]) {
    assert.deepEqual(activityTarget(key + ":" + position + ":" + digest), {
      ...target,
      position,
      digest
    })
  }

  for (const suffix of [
    "0",
    "0:",
    ":" + digest,
    "00:" + digest,
    "-1:" + digest,
    "+1:" + digest,
    "1.2:" + digest,
    "1e2:" + digest,
    "9007199254740992:" + digest,
    "0:" + digest.toUpperCase(),
    "0:" + digest.slice(1),
    "0:" + digest + "0",
    "0:" + digest + ":more",
    "0:" + digest + "\n",
    "0:" + "g".repeat(64)
  ]) {
    await assert.rejects(
      readActivity(key + ":" + suffix, page([item]), assert.fail),
      /Invalid activity identifier/
    )
  }
})

test("a fresh revision cannot reuse a digest from the prior turn revision", async () => {
  const content = [{ type: "content", content: { type: "text", text: "Basil" } }]
  const payload = { ...tool, content, toolCallId: "read" }
  const entries = [{ position: 0, payload }]
  const original = await readActivity(key, page([item]), () => ({ ...data, entries }))
  const fresh = page([{ ...item, revision: 18 }])
  const replaced = original.steps[0].result.replace(key, fresh.lines[0].detail)
  await assert.rejects(
    readActivity(replaced, fresh, () => ({ ...data, entries, revision: 18 })),
    /Tool result is no longer available/
  )
})

test("a changed detail page or ambiguous order cannot replace earlier activity", async () => {
  for (const fields of [
    { itemId: "another" },
    { revision: 19 },
    { entries: [{ position: 1, payload: { ...note, chatItemId: "other" } }] },
    {
      entries: [
        { position: 1, payload: note },
        { position: 1, payload: tool }
      ]
    }
  ])
    await assert.rejects(
      readActivity(key, page([item]), () => ({ ...data, entries: [], ...fields }))
    )
})

test("only the most recent 64 projected actions offer results, even in one group", async () => {
  const entries = Array.from({ length: 65 }, (_, position) => ({
    position,
    payload: {
      ...tool,
      title: String(position),
      toolCallId: "call-" + position,
      content: [{ type: "content", content: { type: "text", text: "Output " + position } }]
    }
  }))
  const reply = page([item])
  const first = await readActivity(key, reply, () => ({ ...data, entries: entries.slice(0, 64) }))
  assert.equal(first.truncated, false)
  const old = first.steps[0].labels[0].result
  assert.match(old, /^work:chat:turn:17:0:[a-f0-9]{64}$/)

  entries.push({ position: 65, payload: { sessionUpdate: "agent_thought_chunk" } })
  const read = () => ({ ...data, entries })
  const result = await readActivity(key, reply, read)
  assert.equal(result.steps.length, 1)
  assert.equal(result.steps[0].labels.length, 64)
  assert.equal(result.steps[0].labels[0].text, "1")
  assert.equal(result.truncated, true)
  await assert.rejects(readActivity(old, reply, read), /no longer available/)

  const latest = result.steps[0].labels.at(-1).result
  assert.deepEqual(await readActivity(latest, reply, read), {
    route: latest,
    ok: true,
    output: "Output 64",
    truncated: false
  })

  entries[0].payload.toolCallId = "call-64"
  await assert.rejects(readActivity(latest, reply, read), /no longer available/)
})

test("adjacent integrations share a disclosure with human-readable individual actions", async () => {
  const calls = [
    { title: "mcp__codevisor__skills", rawInput: {} },
    { title: "codevisor.skills", rawInput: { name: "garden" } },
    { title: "mcp__codevisor__execute", rawInput: { description: "View events\nOther data" } },
    note,
    { title: "tool_search" },
    note,
    { title: "codevisor__skills", status: "failed", rawInput: { name: "tools" } }
  ]
  const entries = calls.map((fields, position) => ({ position, payload: { ...tool, ...fields } }))
  const { steps } = await readActivity(key, page([item]), () => ({ ...data, entries }))
  assert.equal(steps[0].text, "Used 3 integration tools")
  assert.deepEqual(
    steps[0].labels.map((label) => label.icon),
    ["book", "book", "puzzlepiece.extension"]
  )
  assert.deepEqual(
    steps[0].labels.map((label) => label.text),
    ["Listed skills", "Read the garden skill", "View events"]
  )
  assert.equal(steps[2].text, "Used an integration tool")
  assert.equal(steps[4].text, "Couldn’t read the tools skill")
  assert.deepEqual(steps[4].labels, [])
  assert.equal(steps[4].icon, "book")
})

test("skill and workflow summaries prefer wire metadata over legacy fields", async () => {
  const skill = { codevisorSkill: { name: "garden", ok: false } }
  const execution = { codevisorExecution: { description: "Check soil\nMore detail" } }
  const entries = [
    { title: "skill", _meta: skill, meta: { codevisorSkill: { name: "old" } } },
    { title: "execute", _meta: execution, meta: { codevisorExecution: { description: "Old" } } },
    note,
    { title: "skill", meta: skill },
    { title: "execute", meta: execution }
  ].map((fields, position) => ({ position, payload: { ...tool, ...fields } }))
  const { steps } = await readActivity(key, page([item]), () => ({ ...data, entries }))
  for (const index of [0, 2]) {
    assert.deepEqual(steps[index].labels, [
      { text: "Couldn’t read the garden skill", failed: false, icon: "book" },
      { text: "Check soil", failed: false, icon: "puzzlepiece.extension" }
    ])
  }
})
