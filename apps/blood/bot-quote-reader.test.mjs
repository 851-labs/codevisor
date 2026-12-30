import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { threadSetup } from "./thread-refresh-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const platform = { skip: process.platform === "win32" }
const route = "bot:fern"
const question = "Df30dCb7-b212-4b35-A2bd-51e35d42ed13"
const answer = "c69e31ab-E582-4efb-9b49-fa44D8f96209"
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const userTag = `<codevisor-quote role="user" message="${question}">Which file?</codevisor-quote>`
const botTag = `<codevisor-quote role="assistant" message="${answer}">Guide</codevisor-quote>`

async function setup(t, options = {}) {
  const { sample = botSetup(), mode = "interactive", extra = [], paged = false } = options
  const { routes, conversation, session } = sample
  const { home, pages, root } = await managedServer(t, { routes })
  const [base] = conversation.messages
  conversation.messages = [
    { ...base, id: question, sender: "user", text: "Which file?" },
    { ...base, id: answer, sender: "bot", sequence: 2, text: "Open [Guide](docs/guide.md)." },
    ...extra.map((row, i) => ({ ...base, sequence: i + 3, ...row }))
  ]
  sample.register(pages)
  await registerSession(sample, pages, root)
  const prefix = "/v1/sessions/" + session.id
  pages.delete(prefix + "/conversation")
  const get = "GET " + prefix + "/conversation?limit="
  routes[get + "32"] = () => ({ status: 200, body: conversation })
  const source = { messages: structuredClone(conversation.messages) }
  if (paged) {
    const older = conversation.messages.shift()
    conversation.hasMore = true
    routes[get + "32&before=2"] = () => ({
      status: 200,
      body: { messages: [older], working: false, hasMore: false }
    })
  }
  for (const { sequence } of source.messages) {
    routes[get + "1&before=" + (sequence + 1)] = () => {
      const rows = source.messages.filter((row) => row.sequence <= sequence)
      const messages = structuredClone(rows.slice(-1))
      source.afterRead?.(sequence)
      return {
        status: 200,
        body: { messages, working: false, hasMore: rows.length > 1 }
      }
    }
  }
  const posts = []
  const receipt = { lost: false }
  routes["POST " + prefix + "/prompt"] = (body) => {
    posts.push(body)
    if (receipt.lost) return { disconnect: true }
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
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  await client.open("@bots")
  const reply = await client.open(route)
  assert.ok(reply.ok)
  if (mode === "interactive" && !sample.bot.isArchived) assert.ok(reply.ticket && reply.bot_scope)
  return { client, reply, conversation, source, posts, receipt }
}

function quote(line, excerpt) {
  assert.match(line.bot_quote, uuid, "Missing bot_quote UUID for " + line.message)
  return {
    history: line.bot_quote,
    position: line.bot_sequence,
    message: line.message,
    user: line.user,
    excerpt
  }
}

function request({ ticket }, quotes, text = "How?") {
  return { session: route, ticket, quotes, text, files: [], retry: false }
}

function prompt({ ticket }, text) {
  return { text, messageId: ticket, clientActionId: ticket }
}

test("bot quotes keep their order and exact IDs across a refresh", platform, async (t) => {
  const { reply, client, posts } = await setup(t)
  const [user, bot] = reply.lines
  assert.equal(user.message, question)
  assert.equal(bot.message, answer)
  assert.equal(user.bot_sequence, 1)
  assert.equal(bot.bot_sequence, 2)
  assert.equal(user.user, true)
  assert.equal(bot.user, false)
  assert.equal(bot.text, "Open Guide.")
  const quotes = [quote(bot, "Guide"), quote(user, "Which file?")]
  const fresh = await client.open(route)
  assert.deepEqual(
    fresh.lines.map((line) => line.bot_quote),
    [user.bot_quote, bot.bot_quote]
  )
  const input = request(fresh, quotes)
  assert.equal(await client.submit(input), "accepted")
  assert.deepEqual(posts.at(-1), prompt(fresh, botTag + "\n" + userTag + "\n\nHow?"))
})

test("an older quote sends alone without a trailing separator", platform, async (t) => {
  const { reply, client, posts } = await setup(t, { paged: true })
  assert.ok(reply.before)
  const earlier = await client.open("bot-history:" + route + ":" + reply.before)
  const [user, bot] = earlier.lines
  assert.equal(user.message, question)
  assert.match(reply.lines[0].bot_quote, uuid)
  assert.equal(bot.bot_quote, reply.lines[0].bot_quote)
  const input = request(reply, [quote(user, "Which file?")], "")
  assert.equal(await client.submit(input), "accepted")
  assert.deepEqual(posts.at(-1), prompt(reply, userTag))
})

test("only delivered UUID text without existing quotes can be quoted", platform, async (t) => {
  const extra = [
    { id: "10000000-0000-4000-8000-000000000001", sender: "notice", text: "Paused" },
    { id: "10000000-0000-4000-8000-000000000002", text: "a".repeat(8193) },
    { id: "10000000-0000-4000-8000-000000000003", sender: "user", text: botTag + "\n\nHow?" },
    { id: "10000000-0000-4000-8000-000000000004", text: "", attachments },
    { id: "local-draft", text: "No delivered UUID" }
  ]
  const { reply } = await setup(t, { extra })
  const excluded = reply.lines.slice(2)
  assert.deepEqual(
    excluded.map((line) => line.message),
    extra.map((row) => row.id)
  )
  assert.ok(excluded[0].notice)
  assert.ok(excluded[1].text.endsWith("…"))
  for (const line of excluded) assert.equal(line.bot_quote, undefined, line.message)
  assert.match(reply.lines[0].bot_quote, uuid)
  assert.match(reply.lines[1].bot_quote, uuid)
})

for (const state of ["archived", "read-only"]) {
  test(state + " bot homes show public text without quote offers", platform, async (t) => {
    const sample = botSetup()
    if (state === "archived")
      Object.assign(sample.bot, { isArchived: true, archivedAt: "2026-12-28T10:00:00.000Z" })
    const mode = state === "read-only" ? state : "interactive"
    const { reply } = await setup(t, { sample, mode })
    assert.deepEqual(
      reply.lines.map((line) => line.message),
      [question, answer]
    )
    assert.equal(reply.ticket, undefined)
    for (const line of reply.lines) assert.equal(line.bot_quote, undefined)
  })
}

test("thread events and private thread messages have no bot quote offer", platform, async (t) => {
  const sample = threadSetup()
  sample.messages[2].id = "10000000-0000-4000-8000-000000000005"
  sample.messages[3].id = "10000000-0000-4000-8000-000000000006"
  const { reply, client } = await setup(t, { sample })
  const event = reply.lines.find((line) => line.thread === sample.threadId)
  assert.ok(event)
  assert.equal(event.bot_quote, undefined)
  const thread = await client.open(sample.route)
  assert.deepEqual(
    thread.lines.map((line) => line.text),
    sample.messages.slice(-2).map((row) => row.text)
  )
  for (const line of thread.lines) assert.equal(line.bot_quote, undefined)
})

test("bot quotes bind identity and visible text before accepting a draft", platform, async (t) => {
  const { reply, client, posts } = await setup(t)
  const [user, bot] = reply.lines
  const selected = quote(bot, "Guide")
  for (const change of [
    { history: user.bot_quote },
    { position: user.bot_sequence },
    { message: user.message },
    { user: true },
    { excerpt: "docs/guide.md" },
    { excerpt: "Open Handbook." },
    { excerpt: "</codevisor-quote>" }
  ]) {
    const input = request(reply, [{ ...selected, ...change }])
    assert.equal(await client.submit(input), "blocked", JSON.stringify(change))
  }
  assert.equal(await client.submit(request(reply, [selected], userTag)), "blocked")
  assert.deepEqual(posts, [])
  assert.equal(await client.submit(request(reply, [selected])), "accepted")
  assert.deepEqual(posts.at(-1), prompt(reply, botTag + "\n\nHow?"))
})

test("edits invalidate stale quotes even if the excerpt remains", platform, async (t) => {
  const { reply, client, conversation, source, posts } = await setup(t)
  const previous = quote(reply.lines[0], "Which file?")
  source.messages[0].text = "Which file? Please confirm."
  conversation.messages[0] = source.messages[0]
  const fresh = await client.open(route)
  assert.equal(fresh.lines[0].text, source.messages[0].text)
  assert.ok(fresh.ticket)
  assert.equal(await client.submit(request(fresh, [previous])), "blocked")
  assert.deepEqual(posts, [])
  const current = quote(fresh.lines[0], "Which file?")
  assert.equal(await client.submit(request(fresh, [current])), "accepted")
  assert.deepEqual(posts.at(-1), prompt(fresh, userTag + "\n\nHow?"))
})

for (const change of ["changed", "removed"]) {
  test("a source " + change + " after lookup blocks the whole POST", platform, async (t) => {
    const { reply, client, source, posts } = await setup(t)
    const [user, bot] = reply.lines
    const input = request(reply, [quote(bot, "Guide"), quote(user, "Which file?")])
    source.afterRead = (sequence) => {
      if (sequence !== user.bot_sequence) return
      source.afterRead = undefined
      if (change === "removed") source.messages.shift()
      else source.messages[0].text = "Which file? Changed."
    }
    assert.equal(await client.submit(input), "blocked")
    assert.equal(source.afterRead, undefined)
    assert.deepEqual(posts, [])
  })
}

test("the 8192-byte limit includes tags, separators and UTF-8 text", platform, async (t) => {
  const { reply, client, posts } = await setup(t)
  const quotes = [quote(reply.lines[0], "Which file?"), quote(reply.lines[1], "Guide")]
  const prefix = userTag + "\n" + botTag + "\n\n"
  const remaining = 8192 - Buffer.byteLength(prefix)
  const text = "🌱".repeat(Math.floor(remaining / 4)) + "!".repeat(remaining % 4)
  assert.equal(await client.submit(request(reply, quotes, text + "!")), "blocked")
  assert.deepEqual(posts, [])
  assert.equal(await client.submit(request(reply, quotes, text)), "accepted")
  assert.deepEqual(posts.at(-1), prompt(reply, prefix + text))
})

test("a lost receipt requires an explicit retry with the same quotes", platform, async (t) => {
  const { reply, client, posts, receipt } = await setup(t)
  const selected = quote(reply.lines[1], "Guide")
  const input = request(reply, [selected])
  receipt.lost = true
  assert.equal(await client.submit(input), "unknown")
  const first = posts.at(-1)
  assert.deepEqual(first, prompt(reply, botTag + "\n\nHow?"))
  posts.length = 0
  receipt.lost = false
  const retry = { ...input, retry: true }
  const changed = { ...selected, excerpt: "Open" }
  assert.equal(await client.submit({ ...retry, quotes: [changed] }), "blocked")
  assert.equal(await client.submit(input), "unknown")
  assert.deepEqual(posts, [])
  assert.equal(await client.submit(retry), "accepted")
  assert.deepEqual(posts.at(-1), first)
})
