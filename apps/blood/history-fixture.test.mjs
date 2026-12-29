import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt as sessionCreatedAt, sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { timestamp } from "./records.mjs"
import { read } from "./worktree-http.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const session = "sessions/" + sessionId
const transcript = session + "/transcript?limit=16"
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

test("one GET returns the 16 rows preceding session detail", posixOnly, async (t) => {
  const { record, requests, items, detail } = await historyServer(t)
  const path = transcript + "&before=" + detail.nextBefore
  const page = await read(record.port, path, undefined, t.signal)

  assert.deepEqual(requests, ["GET /v1/" + transcript + "&before=46"])
  assert.ok(Number.isSafeInteger(page.eventCursor) && page.eventCursor > 0)
  assert.deepEqual(page, {
    items: items.slice(30, 46),
    nextBefore: "30",
    nextAfter: "after:45",
    hasMore: true,
    hasNewer: true,
    eventCursor: detail.eventCursor,
    stateUpdates: detail.stateUpdates,
    setupActivities: [],
    pendingPlanApproval: false,
    backgroundTasks: [],
    usage: {}
  })
  assert.equal(page.items[0].text, "Message 31")
  assert.equal(page.items.at(-1).text, "Message 46")
})

test("the newest eight messages are visible with Send available", posixOnly, async (t) => {
  const { home, navigation, detail, items, requests } = await historyServer(t)
  const client = await managedClient(home, "interactive")
  t.after(() => client.close())
  const page = await client.open(sessionId)

  assert.equal(navigation.sessions[0].createdAt, sessionCreatedAt)
  assert.equal(detail.session.createdAt, sessionCreatedAt)
  assert.equal(detail.hasMore, true)
  assert.equal(detail.hasNewer, false)
  assert.equal(detail.nextAfter, "after:53")
  assert.equal(page.cursor, detail.eventCursor)
  assert.equal(page.following, false)
  assert.match(page.ticket, uuid)
  assert.equal(page.lines.length, 8)
  assert.deepEqual(
    page.lines.map(({ text, message }) => [text, message]),
    items.slice(46).map((item, index) => ["Message " + (47 + index), item.id])
  )
  assert.equal(
    requests.some((request) => request.includes("/transcript")),
    false
  )
})

test("paging back reaches sequence zero without gaps or repeats", posixOnly, async (t) => {
  const { record, items } = await historyServer(t)
  const get = (path) => read(record.port, path, undefined, t.signal)
  let page = await get(session)
  const all = page.items
  for (const before of ["46", "30", "14"]) {
    assert.equal(page.nextBefore, before)
    page = await get(transcript + "&before=" + page.nextBefore)
    all.unshift(...page.items)
  }

  assert.equal(page.hasMore, false)
  assert.equal(page.nextBefore, undefined)
  assert.equal(page.hasNewer, true)
  assert.equal(page.nextAfter, "after:13")
  assert.equal(all.length, 54)
  assert.deepEqual(all, items)
  const ids = new Set()
  for (const [index, item] of all.entries()) {
    assert.equal(item.sessionId, sessionId)
    assert.equal(item.sequence, index)
    assert.equal(item.text, "Message " + (index + 1))
    assert.ok(timestamp(item.createdAt) && timestamp(item.updatedAt))
    assert.ok(item.createdAt <= item.updatedAt)
    for (const id of [item.id, item.messageId]) {
      assert.match(id, uuid)
      assert.ok(!ids.has(id))
      ids.add(id)
    }
  }
})

test(
  "zero is a valid sequence and excludes the first row when used as before",
  posixOnly,
  async (t) => {
    const { record } = await historyServer(t, { count: 1 })
    const latest = await read(record.port, transcript, undefined, t.signal)
    assert.equal(latest.items[0].text, "Message 1")
    assert.equal(latest.nextAfter, "after:0")
    assert.equal(latest.hasNewer, false)

    const empty = await read(record.port, transcript + "&before=0", undefined, t.signal)
    assert.deepEqual(empty.items, [])
    assert.equal(empty.hasMore, false)
    assert.equal(empty.hasNewer, false)
    assert.equal(empty.nextBefore, undefined)
    assert.equal(empty.nextAfter, undefined)
  }
)

test("refresh moves the tail and echoes without changing prior rows", posixOnly, async (t) => {
  const { record, navigation, refresh } = await historyServer(t, { count: 8 })
  const get = (path) => read(record.port, path, undefined, t.signal)
  const first = await get(session)
  const cursor = navigation.eventCursor
  assert.equal(first.hasMore, false)
  assert.equal(first.nextBefore, undefined)

  refresh(2)
  const fresh = await get(session)
  const older = await get(transcript + "&before=" + fresh.nextBefore)
  assert.ok(navigation.eventCursor > cursor)
  assert.ok(fresh.eventCursor > first.eventCursor)
  assert.equal(older.eventCursor, fresh.eventCursor)
  assert.equal(fresh.nextBefore, "2")
  assert.equal(fresh.nextAfter, "after:9")
  assert.equal(fresh.items.length, 8)
  assert.deepEqual(older.items, first.items.slice(0, 2))
  assert.deepEqual(fresh.items.slice(0, 6), first.items.slice(2))
  assert.equal(fresh.items.at(-1).text, "Message 10")
  assert.deepEqual(
    fresh.conversation,
    fresh.items.map(({ id, role, messageId, text, createdAt }) => ({
      id,
      role,
      messageId,
      text,
      createdAt,
      isGenerating: false
    }))
  )
})
