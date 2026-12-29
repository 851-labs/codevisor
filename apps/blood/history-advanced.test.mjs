import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const session = "/v1/sessions/" + sessionId
const originalCursor = 80
const advancedCursor = 81
const earlierAnswer = "Revised earlier answer"
const latestAnswer = "Revised latest answer"

test("newer session detail pauses Send without relabeling old history", posix, async (t) => {
  const { tail, batch } = await readAcrossAdvance(t)

  assert.equal(batch.ok, true)
  assert.equal(batch.route, sessionId)
  assert.equal(batch.history_key, tail.history_key)
  assert.equal(batch.history_request, tail.before)
  assert.equal(batch.cursor, advancedCursor, "An unchanged cursor leaves the old Send enabled")
  assert.equal(batch.before, "")
  assert.equal(batch.history_first, 0)
  assert.equal(batch.history_last, 1)
  assert.ok(batch.lines.every((line) => !line.streaming))
  assert.deepEqual(
    batch.lines.map(({ position, text }) => [position, text]),
    [
      [0, "Message 1"],
      [1, earlierAnswer]
    ]
  )
  assert.ok(!batch.ticket)
  assert.ok(!batch.queue_ticket)
})

test("a delayed latest read respects the cursor seen after fetching history", posix, async (t) => {
  const { client, pages, routes, detail, original } = await readAcrossAdvance(t)
  pages.delete(session)
  routes["GET " + session] = () => {
    pages.set(session, detail)
    return { status: 200, body: original }
  }

  let latest = await client.open(sessionId)
  if (!latest.ok) {
    assert.deepEqual(latest, { route: sessionId, ok: false, history_floor: advancedCursor })
    latest = await client.open(sessionId)
  }

  assert.equal(latest.ok, true)
  assert.equal(latest.route, sessionId)
  assert.ok(Number.isSafeInteger(latest.cursor))
  assert.ok(latest.cursor >= advancedCursor)
  assert.equal(latest.lines.at(-1).text, latestAnswer)
  assert.ok(latest.ticket)
})

test(
  "two advances during an older read stop after one retry and require a current page",
  posix,
  async (t) => {
    const { client, batch, requests, pages, detail, original } = await readAcrossAdvance(t, 2)
    const floor = { route: sessionId, ok: false, history_floor: originalCursor + 2 }
    assert.deepEqual(batch, floor)
    assert.equal(
      requests.filter((path) => path.startsWith("GET " + session + "/transcript?")).length,
      2
    )
    pages.set(session, original)
    assert.deepEqual(await client.open(sessionId), floor)
    pages.set(session, detail)
    const ready = await client.open(sessionId)
    assert.equal(ready.cursor, floor.history_floor)
    assert.ok(ready.ticket)
    const older = await client.open(`history:${sessionId}:${ready.before}`)
    assert.equal(older.lines.at(-1).text, earlierAnswer + " 2")
  }
)

test(
  "a transcript ahead of both detail reads prevents actions on the older page",
  posix,
  async (t) => {
    const server = await historyServer(t, { count: 10 })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const first = await client.open(sessionId)
    const key = `GET ${session}/transcript?limit=16&before=${first.before}`
    const load = server.routes[key]
    server.routes[key] = (...args) => {
      const snapshot = structuredClone(load(...args))
      snapshot.body.eventCursor++
      return snapshot
    }
    const wait = { route: sessionId, ok: false, history_floor: first.cursor + 1 }
    assert.deepEqual(await client.open(`history:${sessionId}:${first.before}`), wait)
    assert.deepEqual(await client.open(sessionId), wait)
    server.detail.eventCursor++
    const fresh = await client.open(sessionId)
    assert.equal(fresh.cursor, wait.history_floor)
    assert.ok(fresh.ticket)
  }
)

async function readAcrossAdvance(t, advances = 1) {
  const server = await historyServer(t, { count: 10 })
  server.detail.eventCursor = originalCursor
  const original = structuredClone(server.detail)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())

  const tail = await client.open(sessionId)
  assert.equal(tail.ok, true)
  assert.equal(tail.route, sessionId)
  assert.equal(tail.cursor, originalCursor)
  assert.equal(tail.history_first, 2)
  assert.equal(tail.before, "2")
  assert.ok(tail.history_key)
  assert.ok(tail.ticket)
  assert.equal(tail.following, false)
  assert.equal(tail.lines.at(-1).text, "Message 10")

  advanceAfterTranscript(server, tail.before, advances)
  const batch = await client.open(`history:${sessionId}:${tail.before}`)
  return { ...server, client, original, tail, batch }
}

function advanceAfterTranscript({ routes, items, detail, refresh }, before, advances) {
  const key = `GET ${session}/transcript?limit=16&before=${before}`
  let count = 0
  const load = routes[key]
  routes[key] = (...args) => {
    const snapshot = structuredClone(load(...args))
    count++
    if (count === advances) delete routes[key]
    const suffix = count > 1 ? " " + count : ""
    detail.eventCursor = originalCursor + count
    revise(items[1], earlierAnswer + suffix, detail.eventCursor)
    revise(items.at(-1), latestAnswer + suffix, detail.eventCursor)
    refresh()
    return snapshot
  }
}

function revise(item, text, cursor) {
  item.text = text
  item.revision++
  item.textRevision = cursor
  item.textGeneration++
  Object.assign(item.textResource.fields[0], {
    sizeBytes: text.length * 2,
    revision: item.textRevision,
    generation: item.textGeneration
  })
}
