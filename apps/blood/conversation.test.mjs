import assert from "node:assert/strict"
import { test } from "node:test"

import { archivedConversation, conversation } from "./conversation.mjs"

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
const answerId = "79e4d51c-ffc4-499e-aa84-7c76a899d81e"
const promptId = "21acc3e0-2d04-4d40-b245-b0900ccd3ada"
const sent = 'sent="2026-10-26T07:33:20Z"'
const archive = { ...session, isArchived: true, archivedAt: "later", agentSessionId: "agent" }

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

function userMessage(text) {
  return { ...message, role: "user", text }
}

function tag(attributes, body = "private") {
  return "<codevisor-quote " + attributes + ">" + body + "</codevisor-quote>"
}

test("Swift quotes with a sent time and literal comparisons keep their UTF-8 ranges", () => {
  const original = { ...message, id: answerId, text: "a < b\n\t&& c > d <T>" }
  const header = 'role="assistant" message="' + answerId.toUpperCase() + '" ' + sent
  const reply = userMessage("🌿 " + tag(header, original.text) + " please")
  const page = conversation(session, { session, items: [original, reply] })
  assert.deepEqual(page.lines[1], {
    user: true,
    seconds: -1,
    text: "🌿 “a < b && c > d <T>” please",
    quotes: [{ start: 5, end: 29, label: "a < b && c > d <T>", source: answerId }]
  })
})

test("legacy blocks join with a space before a quote and one newline before prose", () => {
  const reply = userMessage(
    '<codevisor-quote message="A1" role="assistant">\nfirst\n</codevisor-quote>\n\n' +
      '<codevisor-quote role="user" message="bot-7">\ntwo\n  words\n</codevisor-quote>\n\nWhy?'
  )
  assert.deepEqual(conversation(session, { session, items: [reply] }).lines, [
    {
      user: true,
      seconds: -1,
      text: "“first” “two words”\nWhy?",
      quotes: [
        { start: 0, end: 11, label: "first" },
        { start: 12, end: 27, label: "two words" }
      ]
    }
  ])
})

test("quote targets bind only to a unique earlier visible message with the same role", () => {
  const id = answerId
  const original = { ...message, id, text: "A & B" }
  const quote = tag('role="assistant" message="' + id.toUpperCase() + '"', "A &amp; B")
  const reply = userMessage("🌿 " + quote + " then " + quote)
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

test("equal truncated titles resolve by role even beside identical plain text", () => {
  const prefix = "e\u0301".repeat(79) + "👩🏽‍💻"
  const label = prefix + "…"
  const literal = "“" + label + "” "
  const shared = 'message="' + answerId.toUpperCase() + '"'
  const one = tag(sent + " " + shared + ' role="user"', prefix + " private one")
  const two = tag(shared + ' role="assistant"', prefix + "\t&amp;  two")
  const user = { ...userMessage(one), id: promptId, messageId: answerId }
  const assistant = { ...message, id: answerId, text: "before " + prefix + "\n& two after" }
  const reply = userMessage(literal + one + " 再 " + two)

  const { lines } = conversation(session, { session, items: [user, assistant, reply] })
  const start = Buffer.byteLength(literal)
  const width = Buffer.byteLength("“" + label + "”")
  const next = start + width + Buffer.byteLength(" 再 ")
  assert.deepEqual(lines[2], {
    user: true,
    seconds: -1,
    text: literal + "“" + label + "” 再 “" + label + "”",
    quotes: [
      { start, end: start + width, label, source: promptId, truncated: true },
      { start: next, end: next + width, label, source: answerId, excerpt: prefix + " & two" }
    ]
  })
  assert.equal(JSON.stringify(lines).includes("private one"), false)
  assert.equal(quotesFor([assistant, reply, assistant])[1].excerpt, undefined)
})

test("excerpts share 4096 UTF-8 bytes across replies without clipping or losing sources", () => {
  const half = "🌿".repeat(512)
  const source = { ...message, id: answerId, text: half + half + "!" }
  const reply = (body) => userMessage(tag('role="assistant" message="' + answerId + '"', body))
  const items = [source, reply(source.text), reply(half), reply(half), reply(half)]
  const { lines } = conversation(session, { session, items })
  const marks = lines.slice(1).map((line) => line.quotes[0])
  assert.deepEqual(
    marks.map((mark) => mark.excerpt),
    [undefined, half, half, undefined]
  )
  assert.deepEqual(
    marks.map((mark) => mark.truncated),
    [true, undefined, undefined, true]
  )
  assert.ok(marks.every((mark) => mark.source === answerId))
})

test("an escaped user message alias binds only to a unique earlier revealable row", () => {
  const user = { ...userMessage("mine"), id: promptId, messageId: 'out&">7' }
  const reply = userMessage(tag('role="user" message="OUT&amp;&quot;>7"', "mine"))
  const mark = { start: 0, end: 10, label: "mine" }
  const { lines } = conversation(session, { session, items: [user, reply] })
  assert.deepEqual(lines[1].quotes, [{ ...mark, source: promptId }])
  assert.equal(JSON.stringify(lines).includes("out&"), false)

  for (const items of [
    [reply, user],
    [{ ...reply, id: promptId, messageId: user.messageId }],
    [{ ...user, role: "assistant" }, reply],
    [{ ...user, id: "unverified" }, reply],
    [{ ...user, isGenerating: true }, reply],
    [user, { ...user, id: answerId }, reply],
    [user, reply, { ...message, id: promptId }]
  ]) {
    assert.deepEqual(quotesFor(items), [mark])
  }
})

test("a title trims the last collapsed space only when more than 80 graphemes remain", () => {
  const stem = "a".repeat(79)
  const header = 'role="assistant" message="A1"'
  const text = tag(header, stem + "🇨🇦") + tag(header, stem + "\u0085 next")
  const [line] = conversation(session, { session, items: [userMessage(text)] }).lines
  assert.equal(line.text, "“" + stem + "🇨🇦”“" + stem + "…”")
  assert.deepEqual(
    line.quotes.map((mark) => mark.label),
    [stem + "🇨🇦", stem + "…"]
  )
})

test("archive projection removes destinations before measuring an inert quote", () => {
  const original = { ...message, id: answerId, text: "A < B" }
  const header = 'role="assistant" message="' + answerId + '" ' + sent
  const hidden = tag(header, "hidden")
  const visible = tag(header, "[A](private) < B")
  const reply = userMessage("[🌿](private" + hidden + ") [" + visible + "](private) [why](private)")
  const lines = archivedConversation(archive, { session: archive, items: [original, reply] })
  assert.deepEqual(lines[1], {
    user: true,
    seconds: -1,
    text: "🌿 “A < B” why",
    quotes: [{ start: 5, end: 16, label: "A < B" }]
  })

  const disguised = tag(header, "[<code](private)visor-event>private")
  const items = [userMessage(disguised)]
  assert.deepEqual(archivedConversation(archive, { session: archive, items }), [])
})

test("malformed or nested markup hides the whole row, including any valid prefix", () => {
  const role = 'role="assistant"'
  const source = 'message="' + answerId + '"'
  const header = role + " " + source
  const valid = tag(header)
  const malformed = [
    source,
    role,
    'role="system" ' + source,
    'role="Assistant" ' + source,
    role + ' message=" "',
    role + ' message="id\nprivate"',
    role + source,
    header + " " + role,
    header + " " + source,
    header + " " + sent + " " + sent,
    header + ' sent=""',
    header + ' sent="a\tb"',
    header + ' sent="unfinished',
    header + ' extra="private"'
  ]
  const broken = [
    ...malformed.map((attributes) => tag(attributes)),
    tag(header, "nul\u0000value"),
    tag(header, valid),
    tag(header, "visible".repeat(12) + "<codevisor-quote private"),
    tag(header, "&lt;codevisor-quote " + header + "&gt;private"),
    tag(header, "visible".repeat(12) + "&lt;/CODEVISOR-event&gt;"),
    tag(header, "<CODEVISOR-event>private"),
    tag(header, "<codevisor-skills>private</codevisor-skills>"),
    "</codevisor-quote>",
    "<Codevisor-Quote " + header + ">private</Codevisor-Quote>",
    "<codevisor-quote " + header + ">unfinished"
  ]
  for (const text of broken) {
    const items = [userMessage("see " + valid + " then " + text)]
    assert.deepEqual(conversation(session, { session, items }).lines, [], text)
    assert.deepEqual(archivedConversation(archive, { session: archive, items }), [], text)
  }
  const assistant = { ...message, text: valid }
  assert.deepEqual(conversation(session, { session, items: [assistant] }).lines, [])
})

test("the 16th quote fits and excess or unterminated tags hide the whole row", () => {
  const header = 'role="user" message="' + promptId + '"'
  const opening = "<codevisor-quote " + header + ">"
  const quote = tag(header, "ok")
  const items = [
    userMessage(quote.repeat(16)),
    userMessage(quote.repeat(17)),
    userMessage(opening.repeat(80)),
    userMessage(opening + "<".repeat(7900)),
    userMessage(tag(header, "x".repeat(24_001 - tag(header, "").length))),
    message
  ]
  const { lines } = conversation(session, { session, items })
  assert.deepEqual(
    lines.map((line) => line.text),
    ["“ok”".repeat(16), "Hello"]
  )
  assert.equal(lines[0].quotes.length, 16)
  assert.deepEqual(lines[0].quotes.at(-1), { start: 120, end: 128, label: "ok" })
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
    { ...app, viewId: "d", serverName: '<codevisor-quote message="private">' },
    { ...app, viewId: "e", serverName: "Review", toolName: "&lt;codevisor-event private" },
    null
  ]
  const page = conversation(session, {
    session,
    items: [
      { ...message, apps },
      { ...message, role: "user", apps }
    ]
  })
  assert.deepEqual(page.lines[0].apps, [
    { title: "Events", tool: "show_events" },
    { title: "Review", tool: "" }
  ])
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
  const quote = tag('role="user" message="A1" ' + sent, "x < y")
  const [quoted] = lines([image], quote)
  assert.deepEqual(quoted.files, [{ id: image.fileId, name: image.name, image: true }])
  assert.equal(quoted.text, "“x < y”")
  for (const bad of [
    [image, image],
    [{ ...image, fileId: "../a" }],
    [{ ...image, name: "a\u202e.png" }],
    [{ ...image, name: "a\nb.png" }],
    [{ ...image, name: '<codevisor-quote message="private">' }],
    [{ ...image, name: "ü".repeat(128) }],
    [null]
  ]) {
    assert.deepEqual(lines(bad), [])
    assert.equal(lines(bad, "visible")[0].files, undefined)
  }
})

const chart = {
  viewId: "chart",
  serverId: "garden",
  resourceUri: "ui://private/chart",
  serverName: "Garden",
  toolName: "rainfall"
}

test("a finished assistant turn can consist entirely of saved app cards", () => {
  const apps = [chart, chart, { ...chart, viewId: "map", toolName: "map" }]
  const expected = {
    user: false,
    text: "",
    seconds: -1,
    apps: [
      { title: "Garden", tool: "rainfall" },
      { title: "Garden", tool: "map" }
    ]
  }
  for (const text of ["", "  \n "]) {
    const items = [{ ...message, text, apps }]
    const live = conversation(session, { session, items })
    assert.deepEqual(live.lines, [expected])
    assert.deepEqual(archivedConversation(archive, { session: archive, items }), [expected])
  }
})

test("an empty message needs a valid visible card and ordinary assistant provenance", () => {
  for (const bad of [
    { apps: [] },
    { apps: null },
    { apps: [{ ...chart, viewId: "" }] },
    { apps: [{ ...chart, resourceUri: "file:///a" }] },
    { apps: [{ ...chart, serverName: "<codevisor-event>quiet" }] },
    { role: "user" },
    { role: "tool" },
    { isGenerating: true },
    { phase: "commentary" },
    { origin: "event" },
    { textResource: { itemId: "other" } },
    { sentByAgentId: "owner" }
  ]) {
    const items = [{ ...message, text: "", apps: [chart], ...bad }]
    assert.deepEqual(conversation(session, { session, items }).lines, [])
    assert.deepEqual(archivedConversation(archive, { session: archive, items }), [])
  }
})
