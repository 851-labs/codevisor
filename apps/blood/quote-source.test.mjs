import assert from "node:assert/strict"
import { test } from "node:test"

import { ChatHistory } from "./chat-history.mjs"
import { conversation } from "./conversation.mjs"
import { quotedPrompt } from "./quote-tags.mjs"

const route = {
  id: "chat",
  workspaceId: "work",
  projectId: "project",
  serverId: "local",
  createdAt: "start"
}
const first = "ab08ef4e-18b3-408d-a387-ed158ddd3111"
const second = "9ecaf6e9-be88-45d6-b9d2-71c0bf7cab31"
const outgoing = "e65b3e9a-5362-49f7-8bc1-f700122ec761"

function row(text, fields = {}) {
  return {
    id: first.toUpperCase(),
    sessionId: route.id,
    sequence: 0,
    role: "assistant",
    isGenerating: false,
    createdAt: "then",
    text,
    ...fields
  }
}

function page(items, hasNewer = false) {
  const hasMore = items[0].sequence > 0
  return {
    eventCursor: 10,
    hasMore,
    hasNewer,
    nextAfter: "after:" + items.at(-1).sequence,
    ...(hasMore ? { nextBefore: String(items[0].sequence) } : {}),
    items
  }
}

function open(items, { read = assert.fail, fields, bodies, inspect } = {}) {
  const detail = { ...page(items), session: { ...route }, ...fields }
  const history = new ChatHistory(read, inspect ?? (() => detail))
  const reply = conversation(route, detail, { positions: true, streaming: true, bodies })
  history.latest(route, detail, reply, bodies)
  const select = (excerpt, change) => ({
    history: reply.history_key,
    position: 0,
    message: first,
    user: false,
    excerpt,
    ...change
  })
  const quote = (quotes, current = detail) => history.quoteText(route, current, quotes)
  return { history, detail, reply, select, quote }
}

function tag(role, id, excerpt) {
  return `<codevisor-quote role="${role}" message="${id.toUpperCase()}">${excerpt}</codevisor-quote>`
}

test("Swift tags preserve order, literal bodies and the distinction between line and outgoing IDs", async () => {
  const answer = row("See **A & B** < 4", { messageId: outgoing })
  const prompt = row("old\n\t**literal**", {
    id: second,
    role: "user",
    messageId: outgoing,
    sequence: 1
  })
  const { select, quote } = open([answer, prompt])
  const user = select("old\n\t**literal**", { message: second, user: true, position: 1 })
  const text = await quote([user, select("A & B < 4")])
  assert.equal(
    text,
    tag("user", outgoing, user.excerpt) + "\n" + tag("assistant", first, "A & B < 4")
  )
  const parsed = quotedPrompt(text, (value) => value, { history: true })
  assert.deepEqual(
    parsed.quotes.map(({ mark }) => mark.target),
    [outgoing, first]
  )
  await assert.rejects(quote([{ ...user, message: outgoing }]))
})

test("legacy user IDs fall back to the item and badges cannot be re-quoted", async () => {
  const body = "Before " + tag("assistant", second, "private badge") + " after"
  const { select, quote } = open([row(body, { role: "user", messageId: "legacy" })])
  const user = (text) => select(text, { user: true })
  assert.equal(await quote([user("after")]), tag("user", first, "after"))
  for (const text of ["badge", "Before  after", "“private badge”", "codevisor-quote", body])
    await assert.rejects(quote([user(text)]))
})

test("only exact rendered graphemes can cross inline formatting or block boundaries", async () => {
  const text = [
    "# Read **the** [guide](hidden/path)",
    "one\t two e\u0301 👩‍💻",
    "~~~internal",
    "**literal**",
    "~~~"
  ].join("\n")
  const { select, quote } = open([row(text, { stopDetail: "internal failure" })])
  const excerpt = "Read the guide\n\none\t two e\u0301 👩‍💻\n\n**literal**"
  assert.equal(await quote([select(excerpt)]), tag("assistant", first, excerpt))
  for (const invalid of [
    "**the**",
    "hidden/path",
    "internal",
    "failure",
    "one two",
    "two e",
    "é",
    "👩",
    "💻",
    "guide one"
  ]) {
    await assert.rejects(quote([select(invalid)]), invalid)
  }
})

test("the entire request is checked before loading any prior page", async () => {
  const reads = []
  const { select, quote } = open([row("tail", { id: second, sequence: 1 })], {
    read: (path) => reads.push(path)
  })
  const good = select("tail", { message: second, position: 1 })
  const invalid = [
    { history: first },
    { history: null },
    { position: "1" },
    { position: -1 },
    { position: 1.5 },
    { position: Number.MAX_SAFE_INTEGER + 1 },
    { position: 0 },
    { message: first },
    { message: second.toUpperCase() },
    { user: true },
    { user: 0 },
    { role: "assistant" },
    { sent: "then" },
    { excerpt: "" },
    { excerpt: null },
    { excerpt: "\ud800" },
    { excerpt: " \t\n" }
  ]
  for (const fields of invalid) await assert.rejects(quote([good, { ...good, ...fields }]))
  for (const input of [null, good, [], [null], Array(1), Array(9).fill(good)])
    await assert.rejects(quote(input))
  assert.deepEqual(reads, [])
})

test("batches include eight selections and at most 4096 aggregate UTF-8 bytes", async () => {
  const part = "🌱".repeat(128)
  const { quote, select } = open([row(part + "!")])
  const quotes = Array(8).fill(select(part))
  assert.equal(
    await quote(quotes),
    Array(8)
      .fill(tag("assistant", first, part))
      .join("\n")
  )
  quotes[7] = select(part + "!")
  await assert.rejects(quote(quotes))
})

test("private, partial, streaming and clipped rows never authorize their text", async () => {
  for (const fields of [
    { metadata: { hidden: true } },
    { audience: ["assistant"] },
    { partial: true },
    { truncated: true },
    { origin: "event" },
    { role: "tool" },
    { isGenerating: true, phase: "final" },
    { text: "seed <codevisor-event>private" },
    { text: "seed &amp;lt;codevisor-quote" },
    { text: "seed" + "花".repeat(23000) }
  ]) {
    const { select, quote } = open([row("seed", fields)])
    await assert.rejects(quote([select("seed")]))
  }
})

test("controls, placeholders and disguised delimiters cannot become tag bodies", async () => {
  for (const excerpt of [
    "a\0b",
    "a\u202eb",
    "a\uFFFCb",
    "a\rb",
    "< / Codevisor-event>",
    "&lt;CODEVISOR-quote"
  ]) {
    const { select, quote } = open([row(excerpt, { role: "user" })])
    await assert.rejects(quote([select(excerpt, { user: true })]))
  }
})

test("ownership, stored content and both versions of the public mirror must agree", async () => {
  const item = row("seed")
  const { detail, history, quote, select } = open([item])
  const quotes = [select("seed")]
  await assert.rejects(history.quoteText({ ...route }, detail, quotes))
  for (const fields of [
    { eventCursor: 9 },
    { private: true },
    { conversation: [{ ...item, hidden: true }] },
    { conversation: [{ ...item, text: "edited" }] },
    { items: [{ ...item, revision: 2 }] },
    { items: [{ ...item, text: "seed changed" }] }
  ])
    await assert.rejects(quote(quotes, { ...detail, ...fields }))
  for (const fields of [
    { workspaceId: "other" },
    { harnessAccountId: "other" },
    { agentSessionId: "other" },
    { isArchived: true },
    { isBot: true }
  ])
    await assert.rejects(quote(quotes, { ...detail, session: { ...route, ...fields } }))

  const hidden = open([item], { fields: { conversation: [{ ...item, hidden: true }] } })
  await assert.rejects(hidden.quote([hidden.select("seed")], detail))
})

test("earlier selections need a displayed row, a fresh lookup and unchanged ownership", async () => {
  const old = row("Earlier **answer**")
  const tail = row("Latest", { sequence: 1, id: second })
  const reads = []
  const current = { ...page([tail]), session: { ...route } }
  const { history, detail, reply, quote, select } = open([tail], {
    read(path) {
      reads.push(path)
      return page([{ ...old }], true)
    },
    inspect: () => current
  })
  const prior = select("Earlier answer")
  const latest = select("Latest", { position: 1, message: second })
  await assert.rejects(quote([prior]))
  assert.deepEqual(reads, [])
  const earlier = await history.earlier(route, detail, reply.before)
  assert.equal(earlier.reply.history_key, prior.history)
  reads.length = 0
  await assert.rejects(quote([prior, { ...latest, user: true }]))
  assert.deepEqual(reads, [])
  assert.equal(
    await quote([prior, latest, select("answer")]),
    [
      tag("assistant", first, "Earlier answer"),
      tag("assistant", second, "Latest"),
      tag("assistant", first, "answer")
    ].join("\n")
  )
  assert.deepEqual(reads, ["sessions/chat/transcript?limit=1&before=1"])
  old.text += " edited"
  await assert.rejects(quote([latest, prior]))
  old.text = "Earlier **answer**"
  current.session.checkoutId = "other"
  await assert.rejects(quote([prior]))
})

test("a replacement history during lookup invalidates the entire selection", async () => {
  const original = row("original")
  const { history, detail, quote, select } = open([original])
  const pending = quote([select("original")])
  const newer = { ...detail, items: [row("original edited")], eventCursor: 11 }
  history.latest(route, newer, conversation(route, newer, { positions: true }))
  await assert.rejects(pending)
})

test("expanded answers require the same complete body that was displayed", async () => {
  const preview = "x".repeat(24000)
  const answer = preview + " final words"
  const item = row(preview, {
    textRevision: 5,
    textGeneration: 2,
    textResource: {
      itemId: first.toUpperCase(),
      entryKey: "imported-text",
      fields: [
        { name: "text", encoding: "text", revision: 5, generation: 2, sizeBytes: answer.length * 2 }
      ]
    }
  })
  let body = answer
  const session = { ...route }
  const { select, quote } = open([item], {
    bodies: new Map([[item, answer]]),
    inspect: () => ({ ...page([item]), session }),
    read(path) {
      const position = Number(path.split("position=")[1])
      const start = position * 8192
      const end = start + 8192
      return {
        encoding: "text",
        position,
        revision: 2,
        text: body.slice(start, end),
        ...(end < body.length ? { nextPosition: position + 1 } : {})
      }
    }
  })
  assert.equal(await quote([select("final words")]), tag("assistant", first, "final words"))
  body = preview + " other words"
  await assert.rejects(quote([select("words")]))
  body = preview
  await assert.rejects(quote([select("x")]))
  body = answer
  session.hidden = true
  await assert.rejects(quote([select("final words")]))
})

test("workspace visibility applies when the message is offered and when it is selected", async () => {
  const item = row("seed")
  const hidden = { ...route, origin: "codevisor", metadata: { private: true } }
  const original = open([item], { fields: { session: hidden } })
  const current = open([item], { fields: { session: { ...route, origin: "codevisor" } } })
  await assert.rejects(original.quote([original.select("seed")], current.detail))
  await assert.rejects(current.quote([current.select("seed")], original.detail))
  assert.equal(await current.quote([current.select(" \tseed\n")]), tag("assistant", first, "seed"))
})
