import assert from "node:assert/strict"
import { test } from "node:test"

import { botRows } from "./bot-history.mjs"
import { earlierBotPage, latestBotPage } from "./bot-pages.mjs"

const owner = {
  id: "fern",
  session: "session",
  server: "server",
  workspace: "home",
  project: "project"
}

function batch(first, text = "Update") {
  const messages = Array.from({ length: 32 }, (_, i) => ({
    id: "id-" + (first + i),
    sessionId: owner.session,
    sequence: first + i,
    createdAt: "2026-11-10T12:34:56.000Z",
    sender: "bot",
    text
  }))
  return { messages, working: false, hasMore: true }
}

function latest(first, text, prior) {
  const source = batch(first, text)
  return latestBotPage(
    owner,
    botRows(owner, source),
    source,
    [],
    { ticket: "send", bot_scope: "scope", cursor: 42 },
    prior
  )
}

test("bot conversation paging keeps at most 512 delivered messages and never copies the Send ticket", async () => {
  let state = latest(501)
  for (let i = 1; i <= 15; i++) {
    const before = 501 - (i - 1) * 32
    assert.ok(state.reply.before)
    state = await earlierBotPage(owner, state, async (path) => {
      assert.equal(path, "sessions/session/conversation?limit=32&before=" + before)
      return batch(before - 32)
    })
    assert.equal(state.reply.lines.length, (i + 1) * 32)
    assert.equal(state.reply.ticket, undefined)
  }
  assert.equal(state.reply.before, undefined)
  assert.equal(state.reply.truncated, true)
  const next = latest(502, "Update", state)
  assert.equal(next.reply.lines.length, 512)
  assert.equal(next.reply.lines[0].message, "id-22")
  assert.equal(next.reply.lines.at(-1).message, "id-533")
})

test("bot history accounts for escaped JSON bytes and retains the latest message at the wire limit", async () => {
  const content = '"'.repeat(8192)
  let state = latest(501, content)
  state = await earlierBotPage(owner, state, async () => batch(469, content))
  assert.ok(state.reply.lines.length > 32 && state.reply.lines.length < 64)
  assert.equal(state.reply.before, undefined)
  assert.equal(state.reply.truncated, true)
  assert.equal(state.reply.lines.at(-1).message, "id-532")
  assert.ok(Buffer.byteLength(JSON.stringify(state.reply)) + 1 < 2 ** 20)
})

test("the bot timeline keeps original positions across page prepends and new arrivals", async () => {
  const page = batch(65)
  page.messages = page.messages.map((message, i) => ({ ...message, sequence: 65 + i * 2 }))
  const fresh = botRows(owner, page)
  const first = latestBotPage(owner, fresh, page, [], {
    bot_scope: "scope",
    bot_slots: ["one", "two"]
  })
  const older = await earlierBotPage(owner, first, async () => batch(33))
  const view = older.reply.lines
  assert.equal(view[0].bot_sequence, 33)
  assert.equal(view[31].bot_sequence, 64)
  assert.equal(view[32].bot_sequence, 65)
  assert.equal(view.at(-1).bot_sequence, 127)
  assert.equal(older.reply.bot_slots, undefined)
  assert.equal(fresh[0].line.bot_sequence, undefined)
  const newMessage = { ...page.messages.at(-1), id: "one", sender: "user", sequence: 131 }
  const next = { ...page, messages: [...page.messages.slice(1), newMessage] }
  const refreshed = latestBotPage(owner, botRows(owner, next), next, [], {}, older)
  assert.equal(refreshed.reply.lines[31].bot_sequence, 64)
  assert.equal(refreshed.reply.lines.at(-2).bot_sequence, 127)
  assert.equal(refreshed.reply.lines.at(-1).message, "one")
  assert.equal(refreshed.reply.lines.at(-1).bot_sequence, 131)
})

test("bot recall only uses delivered user text that the reader has not shortened or rewritten", () => {
  const page = batch(83)
  page.messages[0].text = "Assistant"
  const user = (i, text) => Object.assign(page.messages[i], { sender: "user", text })
  user(1, "Check\r\nthis")
  user(2, "x".repeat(8300))
  user(3, "/reset")
  const rows = botRows(owner, page)
  const { reply } = latestBotPage(owner, rows, page, [], {}, undefined)
  assert.deepEqual(
    reply.lines.filter((row) => row.bot_recall).map((row) => row.text),
    ["Check\nthis", "/reset"]
  )
})
