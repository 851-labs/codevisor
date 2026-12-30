import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"
import { submission } from "./reader.mjs"

const artwork = {
  aliases: { fileNames: {}, fileExtensions: {} },
  icons: {},
  harnesses: [],
  artwork: []
}
const managed = { skip: process.platform === "win32" }
const route = "bot:fern"

async function home(t, mode) {
  const setup = botSetup()
  const { routes, session, conversation, context } = setup
  const server = await managedServer(t, { routes })
  setup.register(server.pages)
  const { page, navigation } = await registerSession(setup, server.pages, server.root)
  const client = await localSession(server.home, mode, artwork)
  t.after(() => client.callbacks.close())
  const post = "POST /v1/sessions/" + session.id + "/prompt"
  const posts = []
  routes[post] = (body) => {
    posts.push(body)
    return {
      status: 202,
      body: {
        accepted: true,
        sessionId: session.id,
        queueItemId: body.messageId,
        delivered: "sent"
      }
    }
  }
  function echo(index, answer) {
    const { text, messageId } = posts[index]
    const { messages } = conversation
    const sequence = messages.length + 1
    const parent = { sessionId: session.id, createdAt: session.createdAt }
    messages.push(
      { ...parent, id: messageId, sender: "user", text, sequence },
      { ...parent, id: "reply-" + index, sender: "bot", text: answer, sequence: sequence + 1 }
    )
    page.eventCursor++
    context.eventCursor++
    navigation.eventCursor++
    session.latestBotMessage = { text: answer }
    page.session.latestBotMessage = { text: answer }
  }
  await client.open("@bots")
  const fresh = () => client.open(route)
  const writes = () => server.requests.filter((request) => !request.startsWith("GET "))
  return { fresh, echo, post, posts, writes, submit: client.callbacks.submit }
}

test(
  "the installed bot composer can send again after the exact conversation echo",
  managed,
  async (t) => {
    const { fresh, echo, post, posts, writes, submit } = await home(t, "interactive")
    let reply = await fresh()
    const expected = ["Hello"]
    for (const [text, answer] of [
      ["Review the shortcuts.", "Arrow keys are ready."],
      ["And focus?", "Focus stays here."]
    ]) {
      const { ticket } = reply
      assert.ok(ticket)
      const index = posts.length
      const line = "@send:" + JSON.stringify({ session: route, ticket, text, retry: false })
      assert.equal((await submission(line, submit)).delivery, "accepted")
      assert.equal((await fresh()).ticket, undefined)
      assert.deepEqual(posts[index], { text, messageId: ticket, clientActionId: ticket })
      echo(index, answer)
      reply = await fresh()
      expected.push(text, answer)
      assert.deepEqual(
        reply.lines.map((row) => row.text),
        expected
      )
      assert.equal(reply.confirmed, ticket)
      assert.ok(reply.ticket && reply.ticket !== ticket)
    }
    assert.deepEqual(writes(), [post, post])
  }
)

test("the same verified bot conversation stays draft-only while browsing", managed, async (t) => {
  const { fresh, writes, submit } = await home(t, "read-only")
  const reply = await fresh()
  assert.ok(reply.ok && reply.bot_scope)
  assert.equal(reply.ticket, undefined)
  assert.equal(submit, undefined)
  assert.deepEqual(writes(), [])
})
