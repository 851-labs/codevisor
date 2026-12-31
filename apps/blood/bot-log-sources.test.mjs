import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botLogRows, safeText } from "./bot-log-rows.mjs"

const { bot, session } = botSetup()
const owner = { id: bot.id, session: session.id }
const voice = "5ca11ed0-0000-4000-8000-000000000001"
const attribution = { kind: "app", viewId: "v", plugin: "Example" }

function prompt(text, fields = {}) {
  return {
    id: "prompt",
    sessionId: session.id,
    sequence: 1,
    role: "user",
    messageId: "message-1",
    createdAt: session.createdAt,
    isGenerating: false,
    text,
    ...fields
  }
}

function rows(item, copy) {
  const page = { items: [item] }
  if (copy) page.conversation = [copy]
  return botLogRows(owner, page)
}

function block(header, body = "PRIVATE delivery text") {
  return "<codevisor-event " + header + ">\n" + body + "\n</codevisor-event>"
}

function events(...blocks) {
  return rows(prompt(blocks.join("\n\n"), { origin: "event" }))
}

test("the reader can check activity text with the transcript disclosure filter", () => {
  assert.equal(safeText("Read Sidebar.swift"), true)
  assert.equal(safeText("Ran curl https://example.test/?sig=demo"), false)
  assert.equal(safeText("<analysis>notes</analysis>"), false)
})

test("voice summaries use the verified participant in either direction and never the spoken text", () => {
  const thread = 'type="thread.message" threadId="call" machineId="mac" name="Voice assistant" '
  const incoming = block(thread + 'from="agent" agentId="' + voice.toUpperCase() + '"')
  const outgoing = block(thread + 'to="agent" agentId="' + voice + '"')
  const agent = block(thread + 'from="agent" agentId="other"')
  assert.deepEqual(events(incoming, outgoing, agent), [
    {
      item: "prompt",
      position: 1,
      kind: "event",
      text: "1 voice message\n1 voice message\nAgent sent a message"
    }
  ])
  for (const invalid of [
    incoming.replace('from="agent"', 'from="bot"'),
    incoming.replace('machineId="mac"', ""),
    incoming.replace('from="agent"', 'from="agent" botId="other"')
  ])
    assert.deepEqual(events(invalid), [])
})

const direct = block(
  'machine="Mac" machineId="mac" type="session.user_message" agentId="worker" title="PRIVATE"'
)
const plugin = block('type="plugin.event" plugin="Example" label="PRIVATE"')

test("coalesced wakeups omit direct user messages and preserve typed summaries in order", () => {
  const paused = block('type="session.turn_ended" agentId="worker" stopKind="usageLimit"')
  assert.deepEqual(events(direct, plugin), [
    { item: "prompt", position: 1, kind: "event", text: "Plugin event" }
  ])
  assert.deepEqual(events(paused, direct, plugin, direct), [
    {
      item: "prompt",
      position: 1,
      kind: "event",
      text: "Agent paused at its usage limit\nPlugin event"
    }
  ])
  assert.deepEqual(events(direct), [])
})

test("skipped blocks still count toward the batch limit and require valid public headers", () => {
  for (const invalid of [
    block('type="session.user_message"'),
    block('type="session.user_message" agentId="worker" hidden="true"'),
    block('type="session.user_message" agentId="worker" from="agent"'),
    block('type="session.user_message" agentId="worker"', plugin),
    block('type="unknown"'),
    direct.repeat(32)
  ])
    assert.deepEqual(events(plugin, invalid), [])
})

const handoff = block('type="bot.handoff"', "PRIVATE history\n\nagentId: previous")

test("a fork shows only the prompt after its leading handoff, including safe quotes", () => {
  const quote = '<codevisor-quote role="assistant" message="previous">First</codevisor-quote>'
  const item = prompt(handoff + "\n\nAre you there?")
  assert.deepEqual(rows(item, { ...item }), [
    { item: "prompt", position: 1, kind: "user", text: "Are you there?" }
  ])
  assert.deepEqual(rows(prompt(handoff + "\n\n" + quote + " Why?")), [
    { item: "prompt", position: 1, kind: "user", text: "“First” Why?" }
  ])
})

test("handoff removal cannot expose malformed blocks, private prompts or unsafe quote tails", () => {
  for (const prefix of [
    plugin,
    "Before " + handoff,
    handoff.replace("PRIVATE", plugin),
    handoff.replace('bot.handoff"', 'bot.handoff" hidden="true"'),
    handoff.slice(0, -1),
    handoff + "\n\n" + handoff
  ])
    assert.deepEqual(rows(prompt(prefix + "\n\nAfter")), [])
  for (const suffix of [
    "",
    "After",
    "\n\n<analysis>private",
    "\n\nhttps://example.test/?sig=demo",
    '\n\n<codevisor-quote role="user" message="m">' +
      "a".repeat(100) +
      " password=demo</codevisor-quote>"
  ])
    assert.deepEqual(rows(prompt(handoff + suffix)), [])
  const text = handoff + "\n\nAfter"
  assert.deepEqual(rows(prompt(text, { role: "assistant" })), [])
  assert.deepEqual(rows(prompt(text, { origin: "event" })), [])
  assert.deepEqual(rows(prompt(text, { sentByAgentId: "worker", sentByAgentMachineId: "mac" })), [])
})

test("app prompts show user text without attribution and require matching conversation copies", () => {
  const item = prompt("Are you there?", { attribution })
  const { id, role, messageId, text, createdAt, isGenerating } = item
  const copy = { id, role, messageId, text, createdAt, isGenerating }
  const expected = [{ item: "prompt", position: 1, kind: "user", text }]
  assert.deepEqual(rows(item), expected)
  assert.deepEqual(rows(item, copy), expected)
  assert.deepEqual(rows(item, { ...copy, attribution }), expected)
  assert.deepEqual(rows(item, { ...copy, attribution: { ...attribution, viewId: "other" } }), [])
  const app = { ...attribution, viewId: "app-view-123" }
  const file = {
    fileId: "file-1",
    name: "app-view-123.png",
    mimeType: "image/png",
    sizeBytes: 52,
    kind: "image"
  }
  assert.deepEqual(rows(prompt("See APP-VIEW-123", { attribution: app, attachments: [file] })), [
    { item: "prompt", position: 1, kind: "user", text: "See …\n\nAttachment: ….png" }
  ])
})

test("app attribution cannot legitimize private, ambiguous or malformed sources", () => {
  for (const fields of [
    { role: "assistant" },
    { sentByAgentId: "worker", sentByAgentMachineId: "mac" },
    { origin: "event", text: plugin },
    { isGenerating: true },
    { meta: { private: true } },
    { text: "https://example.test/?sig=demo" },
    { attribution: null },
    { attribution: { kind: "app" } },
    { attribution: { ...attribution, kind: "agent" } },
    { attribution: { ...attribution, viewId: "../other" } },
    { attribution: { ...attribution, viewId: "PROMPT" } },
    { attribution: { ...attribution, plugin: " " } },
    { attribution: { ...attribution, plugin: 42 } },
    { attribution: { ...attribution, hidden: true } }
  ])
    assert.deepEqual(rows(prompt("After", { attribution, ...fields })), [], JSON.stringify(fields))
})
