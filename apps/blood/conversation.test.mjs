import assert from "node:assert/strict"
import { test } from "node:test"

import { conversation } from "./conversation.mjs"

const session = {
  id: "main",
  serverId: "server",
  projectId: "p",
  workspaceId: "w",
  createdAt: "start"
}
const message = {
  sessionId: "main",
  id: "item",
  role: "assistant",
  text: "Hello",
  isGenerating: false
}

test("a response cannot switch identity or mix conversations", () => {
  for (const field of Object.keys(session)) {
    assert.throws(() =>
      conversation(session, { session: { ...session, [field]: "other" }, items: [message] })
    )
  }
  assert.throws(() =>
    conversation(session, { session, items: [message, { ...message, sessionId: "other" }] })
  )
  assert.throws(() =>
    conversation(session, { session: { ...session, isArchived: true }, items: [] })
  )
})

test("the read-only view receives settled user and final answer text only", () => {
  const resource = {
    itemId: "item",
    entryKey: "message::123",
    fields: [{ name: "text", encoding: "text", sizeBytes: 10 }]
  }
  const hidden = [
    { phase: "analysis" },
    { isGenerating: true },
    { sentByAgentId: "other" },
    { role: "tool" },
    { text: "<codevisor-event>" },
    { origin: "private" },
    { compaction: {} },
    { textResource: { ...resource, entryKey: "thinking" } },
    { textResource: { ...resource, itemId: "other" } },
    { textResource: { ...resource, fields: [] } }
  ]
  const quote =
    '<codevisor-quote role="assistant" message="79E4D51C-FFC4-499E-AA84-7C76A899D81E">View   checked</codevisor-quote> Reply'
  const page = {
    session,
    items: [
      { ...message, role: "user", text: quote },
      ...hidden.map((patch) => ({ ...message, ...patch })),
      {
        ...message,
        textResource: resource,
        startedAt: "2025-01-01T00:00:00Z",
        endedAt: "2025-01-01T00:00:07.9Z"
      }
    ]
  }
  assert.deepEqual(conversation(session, page).lines, [
    { text: "“View checked” Reply", user: true, seconds: -1 },
    { text: "Hello", user: false, seconds: 7 }
  ])
})

test("keep the newest page in order within the text budget", () => {
  const items = Array.from({ length: 64 }, (_, i) => ({
    ...message,
    text: String(i).padStart(8192, "0")
  }))
  const reply = conversation(session, { session, items })
  assert.equal(reply.lines.length, 8)
  assert.equal(reply.lines[0].text, items[56].text)
  assert.equal(reply.lines.at(-1).text, items[63].text)
})

test("session labels reflect the latest option snapshot and omit unrelated settings", () => {
  const sessionData = {
    ...session,
    harnessId: "code",
    harnessAccountId: "never-share",
    configSelections: { model: "old", thought_level: "high" }
  }
  const stateUpdates = [
    {
      sessionUpdate: "config_option_update",
      configOptions: [{ category: "model", currentValue: "last" }]
    },
    {
      sessionUpdate: "config_option_update",
      configOptions: [
        { category: "model", currentValue: "new", options: [{ name: "New model", value: "new" }] },
        {
          category: "thought_level",
          currentValue: "low",
          options: [{ name: "Low", value: "low" }]
        },
        { category: "custom", currentValue: "never-share" }
      ]
    },
    { sessionUpdate: "usage_update" }
  ]
  const reply = conversation(session, { session: sessionData, stateUpdates, items: [] })
  assert.deepEqual([reply.harness, reply.model, reply.effort], ["code", "New model", "Low"])
  assert.equal(JSON.stringify(reply).includes("never-share"), false)
  assert.equal(conversation(session, { session: sessionData, items: [] }).model, "old")
  assert.equal(
    conversation(session, {
      session,
      items: [],
      stateUpdates: [
        {
          sessionUpdate: "config_option_update",
          configOptions: [{ category: "model", currentValue: "value\nother" }]
        }
      ]
    }).model,
    ""
  )
})
