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
        { text: tool.title, failed: true }
      ]
    }
  ])
  assert.equal(result.truncated, false)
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
  const entries = Array.from({ length: 65 }, (_, position) => ({
    position,
    payload: { ...tool, title: String(position) }
  }))
  const result = await readActivity(key, page([item]), () => ({ ...data, entries }))
  assert.equal(result.steps.length, 1)
  assert.equal(result.steps[0].labels.length, 64)
  assert.equal(result.steps[0].labels[0].text, "1")
  assert.equal(result.truncated, true)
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
})
