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
