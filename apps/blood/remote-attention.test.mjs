import assert from "node:assert/strict"
import test from "node:test"

import { validAttentionChange } from "./attention.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { sandbox, sidePlan } from "./remote-side-fixture.mjs"

const rejected = { route: "@attention", ok: false }
const read = {
  latestAttentionSequence: 7,
  lastSeenAttentionSequence: 7,
  unreadCount: 0,
  hasUnreadError: false
}
const unread = { ...read, lastSeenAttentionSequence: 4, unreadCount: 2 }

function request(choice, action = choice.unread ? "read" : "unread") {
  return "@attention:" + JSON.stringify({ ticket: choice.ticket, action })
}

function receipt(choice) {
  return { route: "@attention", ok: true, key: choice.ticket }
}

function attention(f) {
  f.data.page.nextAfter = "after:" + f.data.page.items.at(-1).sequence
  const writes = []
  const session = (id) => f.nav.sessions.find((s) => s.id === id)
  function set(id, fields) {
    Object.assign(session(id), fields)
    f.nav.eventCursor++
    if (id === f.data.page.session.id) {
      Object.assign(f.data.page.session, fields)
      f.data.page.eventCursor = f.nav.eventCursor
    }
  }
  async function refresh() {
    const update = await f.room.prepare(false)
    update.apply()
    return f.room.snapshot().workspaces.find((w) => w.home?.id === f.id)
  }
  function change(path, body) {
    writes.push({ path, body })
    const [, id, action] = path.split("/")
    if (action === "read")
      set(id, {
        lastSeenAttentionSequence: body.throughSequence,
        unreadCount: 0,
        hasUnreadError: false
      })
    else set(id, { unreadCount: 1 })
    return { status: 200, value: { ...session(id) } }
  }
  f.data.attention = change
  return { session, set, writes, refresh, change }
}

for (const [label, connect] of [
  ["connected machine", activeOffice],
  ["sandbox", sandbox]
]) {
  test(
    "manual read and unread on a " +
      label +
      " preserve the conversation and consume each choice once",
    mac,
    async (t) => {
      const f = await connect(t)
      const a = attention(f)
      a.set(f.id, unread)
      const first = await a.refresh()
      const choice = first.home.attention
      assert.equal(choice.unread, true)
      assert.equal(choice.sequence, 7)
      const page = await f.relay(f.id)
      assert.equal(page.read_sequence, 7)
      assert.equal(a.writes.length, 0)
      assert.deepEqual(await f.relay(request(choice)), receipt(choice))
      assert.deepEqual(await f.relay(request(choice)), rejected)
      const next = await a.refresh()
      assert.equal(next.home.attention.unread, false)
      assert.notEqual(next.home.attention.ticket, choice.ticket)
      assert.deepEqual(await f.relay(request(next.home.attention)), receipt(next.home.attention))
      const final = await a.refresh()
      assert.equal(final.home.attention.unread, true)
      assert.equal(final.home.attention.sequence, 7)
      assert.deepEqual(a.writes, [
        { path: "sessions/" + f.id + "/read", body: { throughSequence: 7 } },
        { path: "sessions/" + f.id + "/unread", body: {} }
      ])
      assert.deepEqual(f.local, [])
      assert.deepEqual(f.pair.errors, [])
    }
  )
  test("a " + label + " side chat uses a separate read position", mac, async (t) => {
    const f = await connect(t)
    const a = attention(f)
    a.set(f.id, unread)
    const previous = (await a.refresh()).home.attention
    const launch = await f.relay("@launch:" + JSON.stringify(sidePlan(f.room)))
    assert.equal(launch.delivery, "accepted")
    const id = f.nav.sessions.find(
      (s) => s.workspaceId === a.session(f.id).workspaceId && s.id !== f.id
    ).id
    a.set(id, { ...unread, latestAttentionSequence: 9 })
    const fresh = await a.refresh()
    assert.deepEqual(fresh.home.attention, previous)
    const choice = fresh.tabs.find((tab) => tab.id === id).attention
    assert.notEqual(choice.ticket, previous.ticket)
    assert.deepEqual(await f.relay(request(choice)), receipt(choice))
    assert.deepEqual(a.writes, [{ path: "sessions/" + id + "/read", body: { throughSequence: 9 } }])
    assert.deepEqual((await a.refresh()).home.attention, previous)
    assert.equal(a.session(f.id).unreadCount, 2)
  })
}

test("remote read paths accept only a bounded position and unread takes no options", () => {
  const path = "sessions/session/read"
  for (const endpoint of [path, "sessions/session/unread"]) {
    assert.equal(remoteRoute(endpoint, "POST"), true)
    assert.equal(remoteRoute(endpoint, "GET"), false)
    assert.equal(remoteRoute(endpoint, "PATCH"), false)
    assert.equal(remoteRoute(endpoint + "?user=other", "POST"), false)
  }
  assert.equal(validAttentionChange("POST", path, { throughSequence: 0 }), true)
  assert.equal(validAttentionChange("POST", "sessions/session/unread", {}), true)
  for (const body of [
    null,
    {},
    [],
    { throughSequence: null },
    { throughSequence: 2.5 },
    { throughSequence: -1 },
    { throughSequence: 2, extra: true }
  ]) {
    assert.equal(validAttentionChange("POST", path, body), false)
  }
  assert.equal(
    validAttentionChange("POST", "sessions/session/unread", { throughSequence: 4 }),
    false
  )
})

test(
  "a missing history cursor or disagreement with navigation cannot mark an unseen turn as displayed",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = attention(f)
    a.set(f.id, unread)
    await a.refresh()
    const cursor = f.data.page.nextAfter
    delete f.data.page.nextAfter
    const page = await f.relay(f.id)
    assert.equal(page.ok, true)
    assert.equal(page.read_sequence, undefined)
    f.data.page.nextAfter = cursor
    const session = a.session(f.id)
    f.data.page.session = { ...session, latestAttentionSequence: 8 }
    assert.equal((await f.relay(f.id)).read_sequence, undefined)
    assert.deepEqual(a.writes, [])
  }
)

test(
  "a parked sidebar refresh cannot reissue a ticket consumed by another operation",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = attention(f)
    a.set(f.id, unread)
    const first = (await a.refresh()).home.attention
    const deferred = await f.room.prepare(false)
    assert.equal(deferred.changed, false)
    assert.deepEqual(deferred.visible[0].home.attention, first)
    assert.deepEqual(await f.relay(request(first)), receipt(first))
    assert.throws(deferred.apply, /navigation changed/)
    assert.deepEqual(await f.relay(request(first)), rejected)
    assert.equal((await a.refresh()).home.attention.unread, false)
    assert.equal(a.writes.length, 1)
  }
)

test(
  "remote sidebar tickets go live only after installation and stay on their own machine",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const other = await activeOffice(t)
    const a = attention(f)
    const b = attention(other)
    a.set(f.id, unread)
    b.set(other.id, unread)
    const change = await f.room.prepare(false)
    const choice = change.visible[0].home.attention
    await b.refresh()
    assert.deepEqual(await f.relay(request(choice)), rejected)
    assert.deepEqual(await other.relay(request(choice)), rejected)
    change.apply()
    assert.deepEqual(await f.relay(request(choice, "unread")), rejected)
    assert.deepEqual(await f.relay(request(choice)), receipt(choice))
    assert.equal(a.writes.length, 1)
    assert.deepEqual(b.writes, [])
  }
)

test(
  "connected read decisions reject changed activity or identity immediately before submission",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = attention(f)
    a.set(f.id, unread)
    for (const change of [
      (nav, session) => {
        session.latestAttentionSequence++
      },
      (nav, session) => {
        session.lastSeenAttentionSequence++
      },
      (nav, session) => {
        session.hasUnreadError = true
      },
      (nav, session) => {
        session.cwd = "/unrelated"
      },
      (nav, session) => {
        session.workspaceId = "missing"
      },
      (nav, session) => {
        session.serverId = "foreign"
      },
      (nav, session) => {
        session.createdAt = "2025-03-03T00:00:00Z"
      },
      (nav) => {
        nav.eventCursor--
      },
      (nav) => {
        nav.workspaces[0].mainSessionId = "missing"
      },
      (nav) => {
        nav.panes[0].createdAt = "2025-03-03T00:00:00Z"
      },
      (nav) => {
        nav.projects[0].createdAt = "2025-03-03T00:00:00Z"
      }
    ]) {
      const choice = (await a.refresh()).home.attention
      const fresh = structuredClone(f.nav)
      change(
        fresh,
        fresh.sessions.find((s) => s.id === f.id)
      )
      f.data.snapshots.push(fresh)
      assert.deepEqual(await f.relay(request(choice)), rejected, change.toString())
      assert.equal(f.data.snapshots.length, 0)
      assert.deepEqual(a.writes, [])
    }
    const choice = (await a.refresh()).home.attention
    f.account.userId = "someone-else"
    assert.deepEqual(await f.relay(request(choice)), rejected)
    assert.deepEqual(a.writes, [])
    assert.deepEqual(f.local, [])
  }
)

test(
  "a newer message arriving during remote mark read preserves its unread dot",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = attention(f)
    a.set(f.id, unread)
    const choice = (await a.refresh()).home.attention
    f.data.attention = (path, body) => {
      a.change(path, body)
      a.set(f.id, { latestAttentionSequence: 8, lastSeenAttentionSequence: 7, unreadCount: 1 })
      return { status: 200, value: { ...a.session(f.id) } }
    }
    assert.deepEqual(await f.relay(request(choice)), receipt(choice))
    const next = await a.refresh()
    assert.equal(next.home.attention.unread, true)
    assert.equal(next.home.attention.sequence, 8)
    assert.notEqual(next.home.attention.ticket, choice.ticket)
    assert.deepEqual(a.writes[0].body, { throughSequence: 7 })
  }
)

test(
  "a remote read receipt must identify this chat and reflect the selected action",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = attention(f)
    a.set(f.id, unread)
    let count = 0
    for (const result of [
      { status: 200, value: a.session(f.id) },
      { status: 200, value: { ...a.session(f.id), ...read, id: "other" } },
      { status: 202, value: { ...a.session(f.id), ...read } },
      { status: 500, value: { error: "unknown" } }
    ]) {
      const before = count
      const choice = (await a.refresh()).home.attention
      f.data.attention = () => {
        count++
        return result
      }
      assert.deepEqual(await f.relay(request(choice)), rejected)
      assert.deepEqual(await f.relay(request(choice)), rejected)
      assert.equal(count, before + 1)
    }
  }
)
