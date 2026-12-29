import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const answerLength = 11_800

test("editing a displayed answer below history_first resets history", posix, async (t) => {
  const chat = await openChat(t)
  setText(chat.items[1], "Revised 2")
  appendLongTurn(chat)

  const earlier = await reloadAfterReset(chat)
  assert.deepEqual(positions(earlier), [0, 1, 2, 3])
  assert.equal(earlier.lines[1].message, chat.initial.lines[1].message)
  assert.equal(earlier.lines[1].text, "Revised 2")
})

for (const { reason, source, change } of [
  { reason: "the item becomes hidden", source: "items", change: { metadata: { hidden: true } } },
  { reason: "only its mirror changes", source: "conversation", change: { text: "Revised 2" } }
]) {
  test(`a clipped refresh drops the cached answer when ${reason}`, posix, async (t) => {
    const chat = await openChat(t)
    const detail = appendLongTurn(chat)
    Object.assign(detail[source][1], change)

    const earlier = await reloadAfterReset(chat)
    assert.deepEqual(positions(earlier), [0, 2, 3])
  })
}

test("compacting a displayed answer out of the raw overlap resets history", posix, async (t) => {
  const chat = await openChat(t)
  chat.items.splice(1, 1)
  appendLongTurn(chat)

  const earlier = await reloadAfterReset(chat)
  assert.deepEqual(positions(earlier), [0, 2, 3])
})

test("history resets when the mirror hides an answer loaded by paging back", posix, async (t) => {
  const chat = await connect(t)
  setText(chat.items[5], "朝".repeat(answerLength))
  chat.refresh()

  const initial = await chat.client.open(sessionId)
  assert.ok(initial.history_key)
  assert.deepEqual(positions(initial), [4, 5])

  const loaded = await readEarlier(chat.client, initial)
  assert.deepEqual(positions(loaded), [0, 1, 2, 3])
  assert.equal(loaded.lines[1].text, "Message 2")

  const detail = chat.refresh(2)
  detail.conversation[1].metadata = { hidden: true }

  const earlier = await reloadAfterReset({ ...chat, initial })
  assert.deepEqual(positions(earlier), [0, 2, 3])
})

test("identical clipped rows keep the history key as the tail grows", posix, async (t) => {
  const chat = await openChat(t)
  appendLongTurn(chat)

  const latest = await readClipped(chat)
  assert.equal(latest.history_key, chat.initial.history_key)

  const earlier = await readEarlier(chat.client, latest)
  assert.deepEqual(earlier.lines, chat.initial.lines.slice(0, 4))
})

test("an edit replaced at history_first keeps the cached prefix", posix, async (t) => {
  const chat = await openChat(t)
  setText(chat.items[4], "Revised 5")
  appendLongTurn(chat)

  const latest = await readClipped(chat)
  assert.equal(latest.history_key, chat.initial.history_key)
  assert.equal(latest.lines[0].message, chat.initial.lines[4].message)
  assert.equal(latest.lines[0].text, "Revised 5")
})

test("a shorter first page with no prior history discards compacted messages", posix, async (t) => {
  const chat = await openChat(t)
  chat.items.splice(0, 2)
  chat.refresh()
  chat.detail.eventCursor = chat.initial.cursor + 1

  const compacted = await chat.client.open(sessionId)
  assert.notEqual(compacted.history_key, chat.initial.history_key)
  assert.deepEqual(positions(compacted), [2, 3, 4, 5])
  assert.equal(compacted.before, "")
})

async function connect(t) {
  const server = await historyServer(t, { count: 6 })
  setText(server.items[3], "夜".repeat(answerLength))
  server.refresh()

  const client = await managedClient(server.home, "read-only")
  t.after(() => client.close())
  return { ...server, client }
}

async function openChat(t) {
  const chat = await connect(t)
  const initial = await chat.client.open(sessionId)
  assert.ok(initial.history_key)
  assert.deepEqual(positions(initial), [0, 1, 2, 3, 4, 5])
  assert.equal(initial.lines[1].text, "Message 2")
  return { ...chat, initial }
}

function appendLongTurn({ items, refresh }) {
  refresh(2)
  setText(items.at(-1), "朝".repeat(answerLength))
  return refresh()
}

function setText(item, text) {
  item.text = text
  item.textResource.fields[0].sizeBytes = text.length * 2
}

async function readClipped({ client, initial }) {
  const latest = await client.open(sessionId)
  assert.ok(latest.history_key)
  assert.ok(latest.cursor > initial.cursor)
  assert.equal(latest.history_first, 4)
  assert.equal(latest.before, "4")
  assert.deepEqual(positions(latest), [4, 5, 6, 7])
  return latest
}

async function reloadAfterReset(chat) {
  const latest = await readClipped(chat)
  assert.notEqual(latest.history_key, chat.initial.history_key)
  return readEarlier(chat.client, latest)
}

async function readEarlier(client, latest) {
  const earlier = await client.open("history:" + sessionId + ":" + latest.before)
  assert.equal(earlier.history_key, latest.history_key)
  assert.equal(earlier.before, "")
  return earlier
}

function positions(page) {
  return page.lines.map((line) => line.position)
}
