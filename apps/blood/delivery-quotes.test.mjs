import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"

import { mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { promptInput } from "./prompt-input.mjs"
import { submission } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

const user = "df30dcb7-b212-4b35-a2bd-51e35d42ed13"
const answer = "c69e31ab-e582-4efb-9b49-fa44d8f96209"
const outgoing = "ffbc058d-f3bb-40a6-802a-5f55c4108833"

async function open(t, routes = {}) {
  const { detail, home, prompts } = await managedServer(t, { routes })
  Object.assign(detail.items[0], { id: user, messageId: outgoing, text: "Which file?" })
  Object.assign(detail.items[1], {
    id: answer,
    text: "Open [**Guide**](docs/guide.md) and check the plants."
  })
  detail.nextAfter = "after:2"
  mirrorTranscript(detail)
  const client = await managedClient(home, "interactive")
  t.after(() => client.close())
  const page = await client.open(sessionId)
  assert.ok(page.ticket)
  assert.ok(page.history_key)
  const quote = {
    history: page.history_key,
    position: 2,
    message: answer,
    user: false,
    excerpt: "Guide and check"
  }
  const request = {
    session: sessionId,
    ticket: page.ticket,
    text: "How?",
    retry: false,
    quotes: [quote]
  }
  async function send(change = {}) {
    const requestLine = "@send:" + JSON.stringify({ ...request, ...change })
    return submission(requestLine, client.submit)
  }
  return { client, request, quote, send, detail, prompts }
}

test("the Mac reader sends visible labels and typed follow-up text once and binds the persisted quote", async (t) => {
  const { client, send, request, prompts, detail } = await open(t)
  assert.equal((await send()).delivery, "accepted")
  assert.equal((await send()).delivery, "accepted")
  assert.equal(prompts.length, 1)
  const wire = `<codevisor-quote role="assistant" message="${answer.toUpperCase()}">Guide and check</codevisor-quote>\n\nHow?`
  assert.equal(prompts[0].text, wire)
  assert.ok(!Object.hasOwn(prompts[0], "quotes"))
  detail.items.push({
    ...detail.items[0],
    id: randomUUID(),
    messageId: request.ticket,
    sequence: 3,
    text: wire
  })
  detail.eventCursor++
  detail.nextAfter = "after:3"
  mirrorTranscript(detail)
  const echo = await client.open(sessionId)
  const last = echo.lines.at(-1)
  assert.equal(last.outgoing, request.ticket)
  assert.equal(last.quotes[0].source, answer)
  assert.equal(last.quotes[0].label, "Guide and check")
  assert.ok(!JSON.stringify(last).includes("codevisor-quote"))
})

test("a quote-only message uses the original prompt's outgoing identity", async (t) => {
  const { quote, send, prompts } = await open(t)
  const earlier = { ...quote, position: 1, user: true, message: user, excerpt: "Which file?" }
  assert.equal((await send({ quotes: [earlier, quote], text: "" })).delivery, "accepted")
  assert.equal(
    prompts[0].text,
    `<codevisor-quote role="user" message="${outgoing.toUpperCase()}">Which file?</codevisor-quote>\n<codevisor-quote role="assistant" message="${answer.toUpperCase()}">Guide and check</codevisor-quote>`
  )
})

test("forged quote fields, hidden destinations, stale transcripts and tag injection never reach the server", async (t) => {
  const { send, prompts, detail, quote } = await open(t)
  for (const change of [
    { history: randomUUID() },
    { position: 1 },
    { user: true },
    { message: randomUUID() },
    { excerpt: "docs/guide.md" },
    { excerpt: "check the trees" },
    { excerpt: "</codevisor-quote>" },
    { other: "x" }
  ])
    assert.equal((await send({ quotes: [{ ...quote, ...change }] })).delivery, "blocked")
  for (const change of [
    { quotes: [] },
    { quotes: null },
    { quotes: Array(9).fill(quote) },
    { text: "<codevisor-quote>spoof</codevisor-quote>" },
    { text: "/compact" },
    { text: "🌳".repeat(6000) }
  ])
    assert.equal((await send(change)).delivery, "blocked")
  detail.items[1].text = "Guide and check a replacement."
  mirrorTranscript(detail)
  assert.equal((await send()).delivery, "blocked")
  assert.deepEqual(prompts, [])
})

test("launch and ordinary prompt parsers cannot discard a submitted quote", () => {
  assert.equal(promptInput({ text: "Hi", quotes: [{}] }), undefined)
})

test("a lost quote receipt never resends a changed selection or changes either id", async (t) => {
  const sent = []
  const { send, quote } = await open(t, {
    ["POST /v1/sessions/" + sessionId + "/prompt"](body) {
      sent.push(body)
      if (sent.length === 1) return { disconnect: true }
      return {
        status: 202,
        body: { accepted: true, sessionId, queueItemId: body.messageId, delivered: "sent" }
      }
    }
  })
  assert.equal((await send()).delivery, "unknown")
  assert.equal(
    (await send({ retry: true, quotes: [{ ...quote, excerpt: "plants" }] })).delivery,
    "blocked"
  )
  assert.equal((await send()).delivery, "unknown")
  assert.equal(sent.length, 1)
  assert.equal((await send({ retry: true })).delivery, "accepted")
  assert.deepEqual(sent, [sent[0], sent[0]])
})

test("the combined quote and draft budget uses UTF-8 and includes the quote metadata", async (t) => {
  const { send, prompts } = await open(t)
  const tags = `<codevisor-quote role="assistant" message="${answer.toUpperCase()}">Guide and check</codevisor-quote>`
  const text = "🌿".repeat((24_000 - Buffer.byteLength(tags + "\n\n")) / 4)
  assert.equal((await send({ text: text + "!" })).delivery, "blocked")
  assert.deepEqual(prompts, [])
  assert.equal((await send({ text })).delivery, "accepted")
  assert.equal(prompts[0].text, tags + "\n\n" + text)
  assert.equal(Buffer.byteLength(prompts[0].text), 24_000)
})
