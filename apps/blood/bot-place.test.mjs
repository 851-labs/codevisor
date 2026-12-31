import assert from "node:assert/strict"
import { test } from "node:test"

import { events, endpoint, scope, thread, withThread } from "./bot-room-fixture.mjs"

const boundary = "sessions/session/transcript?limit=1&before=11"

async function older() {
  const s = withThread()
  const { directory, data } = s
  data[events].items[0].sequence = 10
  await directory.load()
  await directory.open("bot:echo")
  await directory.open(scope)
  s.page = await directory.open(scope + ":3")
  directory.leave()
  data[boundary] = { ...data[events], eventCursor: 47 }
  data[events] = {
    items: Array.from({ length: 32 }, (_, i) => ({
      id: "more-" + i,
      sessionId: "session",
      sequence: 11 + i,
      role: "assistant",
      text: "Reply " + i
    })),
    hasMore: true,
    hasNewer: false,
    nextBefore: "11",
    nextAfter: "after:42",
    eventCursor: 47
  }
  return s
}

test("returning after events roll off the page rechecks the exact thread and keeps loaded history", async () => {
  const { directory, page, calls } = await older()
  const restored = await directory.open("bot:echo")
  assert.equal(restored.resume_thread, thread)
  assert.equal(
    restored.lines.some((line) => line.thread === thread),
    false
  )
  assert.equal(JSON.stringify(restored).includes("private"), false)
  assert.ok(calls.includes(boundary))
  await assert.rejects(directory.open(scope + ":3"))
  const next = await directory.open(scope)
  assert.equal(next.bot_scope, page.bot_scope)
  assert.deepEqual(next.lines, page.lines)
  assert.equal(next.before, "")
  assert.equal(calls.filter((path) => path === endpoint + "&before=3").length, 1)
})

for (const [label, change] of Object.entries({
  "session replacement": (s) => {
    s.navigation.sessions[0].createdAt = "2026-01-03T00:00:00Z"
  },
  privacy: (s) => {
    s.data[boundary].items[0].private = true
  },
  owner: (s) => {
    s.data[boundary].items[0].sessionId = "session-b"
  },
  position: (s) => {
    s.data[boundary].items[0].sequence = 11
  },
  "row id": (s) => {
    s.data[boundary].items[0].id = "replacement"
  },
  "second event": (s) => {
    s.data[boundary].items.push({ ...s.data[boundary].items[0], id: "duplicate" })
  },
  "unavailable transcript": (s) => {
    s.data[boundary] = undefined
  },
  "history rollback": (s) => {
    s.data[events].items[0].sequence = 10
  },
  "cursor rollback": (s) => {
    s.data[boundary].eventCursor = 46
  },
  "changed page boundary": (s) => {
    s.data[events].nextBefore = "12"
  },
  "incomplete page": (s) => {
    s.data[events].hasNewer = true
  },
  "hidden session": (s) => {
    s.data[events].hidden = true
  }
})) {
  test("thread reentry refuses changed " + label, async () => {
    const s = await older()
    change(s)
    if (label === "session replacement") await s.directory.load()
    const page = await s.directory.open("bot:echo")
    assert.equal(page.resume_thread, undefined)
    const count = s.calls.length
    await assert.rejects(s.directory.open(scope))
    assert.equal(s.calls.length, count)
  })
}

test("an older event cannot revive a thread after its participants change", async () => {
  const { directory, data } = await older()
  await directory.open("bot:echo")
  const [owner, peer] = data["bots/echo/threads"][0].participants
  const next = { ...peer, botId: "other", agentId: "session-c" }
  data["bots/echo/threads"][0].participants = [owner, next]
  data[endpoint].messages[1].from = next
  await assert.rejects(directory.open(scope), /participants/)
})
