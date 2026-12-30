import assert from "node:assert/strict"
import { test } from "node:test"

import { mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { queuedServer, discoverSteering } from "./queue-fixture.mjs"
import { submission } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const user = "df30dcb7-b212-4b35-a2bd-51e35d42ed13"
const assistant = "c69e31ab-e582-4efb-9b49-fa44d8f96209"
const outgoing = "ffbc058d-f3bb-40a6-802a-5f55c4108833"
const userText = "Which file?"
const reply = "**Green** plants."
const green = "Green plants."
const draft = "Tell me more."
const tagged =
  '<codevisor-quote role="user" message="' +
  outgoing.toUpperCase() +
  '">' +
  userText +
  "</codevisor-quote>\n" +
  '<codevisor-quote role="assistant" message="' +
  assistant.toUpperCase() +
  '">' +
  green +
  "</codevisor-quote>"
const path = "/v1/sessions/" + sessionId

function advance(detail) {
  const tail = detail.items.at(-1)
  tail.text += " more"
  tail.revision++
  detail.eventCursor++
  mirrorTranscript(detail)
}

function duringWrite({ detail, pages }, change) {
  const latest = structuredClone(detail)
  change(latest)
  pages.set(path, {
    toJSON() {
      pages.set(path, latest)
      return detail
    }
  })
}

async function open(t, delivery = "queue") {
  const server = await queuedServer(t)
  const { detail, home } = server
  const [question, answer] = detail.items
  detail.items = [
    { ...question, id: user, messageId: outgoing, text: userText },
    {
      ...question,
      id: assistant,
      messageId: "answer",
      role: "assistant",
      text: reply,
      sequence: 2
    },
    { ...question, sequence: 3 },
    { ...answer, sequence: 4 }
  ]
  detail.nextAfter = "after:4"
  mirrorTranscript(detail)
  const client = await managedClient(home, "interactive")
  t.after(() => client.close())
  let page
  if (delivery === "steer") page = await discoverSteering(server, client)
  else page = await client.open(sessionId)
  assert.ok(page.queue_ticket)
  assert.ok(page.history_key)
  const history = page.history_key
  const quotes = [
    { history, position: 1, message: user, user: true, excerpt: userText },
    { history, position: 2, message: assistant, user: false, excerpt: green }
  ]
  const request = {
    session: sessionId,
    ticket: page.queue_ticket,
    text: draft,
    delivery,
    retry: false,
    quotes
  }
  const send = (change = {}) =>
    submission("@send:" + JSON.stringify({ ...request, ...change }), client.submit)
  return { ...server, client, request, send }
}

test(
  "the reply can grow through the final handoff without dropping or misattributing quoted messages",
  posixOnly,
  async (t) => {
    const server = await open(t)
    const { detail, prompts, client, send } = server
    advance(detail)
    duringWrite(server, advance)
    const result = await send()
    assert.equal(result.delivered, "queued")
    assert.equal(prompts.length, 1)
    assert.equal(prompts[0].text, tagged + "\n\n" + draft)
    assert.equal(prompts[0].delivery, "queue")
    server.pages.set(path, detail)
    const update = await client.open(sessionId)
    assert.ok(update.queue_ticket)
    assert.equal(update.prompts.length, 1)
    const preview = update.prompts[0].text
    assert.match(preview, /Which file\?/)
    assert.match(preview, /Green plants\./)
    assert.match(preview, /Tell me more\./)
    assert.doesNotMatch(preview, /codevisor-quote|message=/)
  }
)

for (const accepted of ["steered", "queued"]) {
  test(
    "a quoted steer retains the exact text when delivered as " + accepted,
    posixOnly,
    async (t) => {
      const server = await open(t, "steer")
      server.respond((body) => ({
        status: 202,
        body: { accepted: true, sessionId, queueItemId: body.messageId, delivered: accepted }
      }))
      const result = await server.send({ text: "" })
      assert.equal(result.delivered, accepted)
      assert.equal(server.prompts.length, 1)
      assert.equal(server.prompts[0].text, tagged)
      assert.equal(server.prompts[0].delivery, "steer")
    }
  )
}

for (const [label, change] of [
  [
    "edited quote source",
    (page) => {
      page.items[1].text += " changed"
      mirrorTranscript(page)
    }
  ],
  [
    "hidden quote source",
    (page) => {
      page.items[0].private = true
    }
  ],
  [
    "edited mirror",
    (page) => {
      page.conversation[1].text = "changed"
    }
  ],
  [
    "another turn",
    (page) => {
      page.items.at(-1).turnId = "different-turn"
    }
  ],
  [
    "cursor rollback",
    (page) => {
      page.eventCursor -= 2
    }
  ],
  [
    "changed assistant owner",
    (page) => {
      page.items.at(-1).id = "other"
      mirrorTranscript(page)
    }
  ]
]) {
  test(
    "a running quoted request refuses " + label + " immediately before writing",
    posixOnly,
    async (t) => {
      const server = await open(t)
      duringWrite(server, (page) => {
        advance(page)
        change(page)
      })
      assert.equal((await server.send()).delivery, "blocked")
      assert.deepEqual(server.writes(), [])
    }
  )
}

test("a running assistant is never a source for a queued quote", posixOnly, async (t) => {
  const server = await open(t)
  const last = server.detail.items.at(-1)
  const quote = {
    ...server.request.quotes[1],
    position: last.sequence,
    message: last.id,
    excerpt: last.text
  }
  assert.equal((await server.send({ quotes: [quote] })).delivery, "blocked")
  assert.deepEqual(server.writes(), [])
})
