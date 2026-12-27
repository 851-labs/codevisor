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
    {
      text: "“View checked” Reply",
      user: true,
      seconds: -1,
      quotes: [{ start: 0, end: 18, label: "View checked" }]
    },
    { text: "Hello", user: false, seconds: 7 }
  ])
})

function quotesFor(items) {
  return conversation(session, { session, items }).lines.find((x) => x.quotes)?.quotes
}

test("quote targets bind only to a unique earlier visible message with the same role", () => {
  const id = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
  const original = { ...message, id, text: "A & B" }
  const quote =
    '<codevisor-quote role="assistant" message="' +
    id.toUpperCase() +
    '">A &amp; B</codevisor-quote>'
  const reply = { ...message, role: "user", text: "🌿 " + quote + " then " + quote }
  const badges = quotesFor([original, reply])
  assert.equal(badges.length, 2)
  const bytes = Buffer.from("🌿 “A & B” then “A & B”")
  for (const badge of badges) {
    assert.equal(badge.label, "A & B")
    assert.equal(badge.source, id)
    assert.equal(bytes.subarray(badge.start, badge.end).toString(), "“A & B”")
  }
  for (const items of [
    [reply, original],
    [original, reply, original],
    [{ ...original, role: "user" }, reply],
    [{ ...original, phase: "analysis" }, reply]
  ]) {
    assert.equal(quotesFor(items)[0].source, undefined)
  }
  for (const text of [
    quote.replace(id.toUpperCase(), "-".repeat(36)),
    quote.replace("A &amp; B", "  ")
  ]) {
    assert.equal(conversation(session, { session, items: [{ ...reply, text }] }).lines.length, 0)
  }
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

test("plugin previews expose only unique public display labels", () => {
  const app = {
    viewId: "view",
    serverId: "test",
    machineId: "local",
    resourceUri: "ui://private/hidden",
    serverName: "Events",
    toolName: "show_events"
  }
  const apps = [
    app,
    app,
    { ...app, viewId: "b", resourceUri: "file:/path" },
    { ...app, viewId: "c", serverName: "bad\nlabel" },
    null
  ]
  const page = conversation(session, {
    session,
    items: [
      { ...message, apps },
      { ...message, role: "user", apps }
    ]
  })
  assert.deepEqual(page.lines[0].apps, [{ title: "Events", tool: "show_events" }])
  assert.equal(page.lines[1].apps, undefined)
  assert.equal(JSON.stringify(page).includes("private/hidden"), false)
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

test("file-only messages carry safe display names and never expose storage locations", () => {
  const image = {
    fileId: "9abc0000-1111-4222-8333-9999abcc0000",
    name: "fern.png",
    mimeType: "image/png",
    kind: "image",
    sizeBytes: 81,
    path: "/private/selected-file.png",
    uri: "file:///private/photo",
    bytes: [7]
  }
  const user = { ...message, role: "user" }
  const lines = (attachments, text = "") =>
    conversation(session, {
      session,
      items: [{ ...user, text, attachments }]
    }).lines
  const [line] = lines([image])
  assert.deepEqual(line.files, [{ id: image.fileId, name: image.name, image: true }])
  assert.equal(JSON.stringify(line).includes("private"), false)
  for (const bad of [
    [image, image],
    [{ ...image, fileId: "../a" }],
    [{ ...image, name: "a\u202e.png" }],
    [{ ...image, name: "a\nb.png" }],
    [{ ...image, name: "ü".repeat(128) }],
    [null]
  ]) {
    assert.deepEqual(lines(bad), [])
    assert.equal(lines(bad, "visible")[0].files, undefined)
  }
})
