import assert from "node:assert/strict"
import { test } from "node:test"

import { botEvents } from "./bot-events.mjs"
import { botHistory } from "./bot-history.mjs"

const owner = { id: "a", session: "s", server: "m", project: "p", workspace: "w" }
const secret = "hidden agent payload"
const created = '<codevisor-event type="bot.created">' + secret + "</codevisor-event>"

function thread(id, direction = "from", party = 'name="A &amp; B"') {
  return (
    '<codevisor-event type="thread.message" threadId="' +
    id +
    '" ' +
    direction +
    '="bot" ' +
    party +
    ">" +
    secret +
    "</codevisor-event>"
  )
}

function row(sequence, text, extra = {}) {
  return {
    id: "r" + sequence,
    sequence,
    sessionId: "s",
    role: "user",
    origin: "event",
    createdAt: new Date(sequence * 1000).toISOString(),
    text,
    ...extra
  }
}

function timeline(items, hasMore = false) {
  const messages = [1, 4].map((time, i) => ({
    id: "delivery" + i,
    sessionId: owner.session,
    sequence: i + 1,
    createdAt: new Date(time * 1000).toISOString(),
    sender: "bot",
    text: "Public message " + i
  }))
  const events = botEvents(owner, { items })
  const lines = botHistory(owner, { messages, hasMore, working: false }, new Date(0), events).lines
  assert.ok(!JSON.stringify({ events, lines }).includes(secret))
  return lines
}

test("the zero-sequence creation and paired messages interleave without publishing any event body", () => {
  const lines = timeline([
    row(0, created),
    row(2, thread("topic")),
    row(3, thread("topic", "to")),
    row(6, thread("topic")),
    row(7, thread("elsewhere"))
  ])
  assert.deepEqual(
    lines.map((r) => r.text),
    [
      "Bot created",
      "Public message 0",
      "2 messages with",
      "Public message 1",
      "1 message with",
      "1 message with"
    ]
  )
  assert.equal(lines[2].author, "A & B")
  assert.equal(lines[2].thread, "topic")
  assert.equal(lines[5].thread, "elsewhere")
  assert.ok(lines[0].notice && lines[2].notice)
  assert.equal(new Set(lines.map((r) => r.message)).size, lines.length)
  assert.equal(lines.filter((r) => r.stamp).length, 1)
})

test("same-time events follow the delivery, missing times follow history, and short pages omit earlier events", () => {
  const input = [
    row(0, created),
    row(2, thread("last"), { createdAt: undefined }),
    row(1, thread("first"))
  ]
  const labels = timeline(input, true).map((r) => r.thread ?? r.message)
  assert.deepEqual(labels, ["delivery0", "first", "delivery1", "last"])
})

test("voice markers merge across direction and split on a creation event", () => {
  const party = 'agentId="5ca11ed0-0000-4000-8000-000000000001"'
  const note = thread("voice", "to", party)
  const events = [note, thread("voice", "from", party), created, note]
  const rows = timeline([row(2, events.join("\n"))])
  assert.deepEqual(
    rows.slice(1, 4).map((r) => r.text),
    ["2 voice messages", "Bot created", "1 voice message"]
  )
  assert.equal(rows[1].author, undefined)
})

test("only complete user events yield markers without agent, plugin or malformed markup", () => {
  for (const item of [
    row(0, created, { role: "assistant" }),
    row(0, created, { origin: "codevisor" }),
    row(0, created, { isGenerating: true }),
    row(0, "note\n" + created),
    row(0, created + " prompt"),
    row(0, created.slice(0, -2)),
    row(0, created.replace(secret, created)),
    row(0, created.replace("bot.created", "plugin.event")),
    row(0, thread("../")),
    row(0, thread("t", "to", 'from="other"')),
    row(0, thread("t", "to", 'threadId="fake"')),
    row(0, thread("t", "from", 'name="unterminated'))
  ])
    assert.deepEqual(botEvents(owner, { items: [item] }), [])
})

test("a malformed or foreign page leaves the delivered conversation intact", () => {
  const good = row(1, created)
  const bad = row(2, thread("t"))
  const limit = Array.from({ length: 33 }, (_, index) => row(index, created))
  for (const items of [
    [good, { ...bad, sessionId: "another" }],
    [good, { ...bad, id: "R1" }],
    [good, { ...bad, sequence: 1 }],
    [good, { ...bad, sequence: -1 }],
    [good, null],
    limit,
    null
  ])
    assert.equal(timeline(items).length, 2)
})
