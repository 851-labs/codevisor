import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { fleetSidebar } from "./remote-navigation.mjs"
import { sandbox, sidePlan } from "./remote-side-fixture.mjs"

const read = {
  latestAttentionSequence: 5,
  lastSeenAttentionSequence: 5,
  unreadCount: 0,
  actionRequired: false,
  hasUnreadError: false
}
const unread = { ...read, latestAttentionSequence: 6, unreadCount: 1 }
const fresh = { ...read, latestAttentionSequence: 6, lastSeenAttentionSequence: 6 }

function alerts(f) {
  function set(fields, id = f.id) {
    Object.assign(
      f.nav.sessions.find((s) => s.id === id),
      fields
    )
    f.nav.eventCursor++
  }
  function workspace(rows) {
    return rows.find((w) => w.home?.id === f.id)
  }
  async function update(reply = {}) {
    const change = await f.room.prepare(false)
    change.apply()
    change.publish(reply)
    const row = workspace(change.visible)
    return { row, changed: change.changed, notices: reply.notices ?? [] }
  }
  return { set, workspace, update }
}

for (const [label, connect] of [
  ["machine", activeOffice],
  ["sandbox", sandbox]
]) {
  test(
    label + " alerts start silently and track transitions including questions without new messages",
    mac,
    async (t) => {
      const f = await connect(t)
      const a = alerts(f)
      a.set(read)
      const first = await a.update()
      assert.deepEqual(first.notices, [])
      const workspace = first.row.id
      const chat = first.row.home.notice_key
      assert.match(chat, /^peer:[a-f0-9]{64}$/)
      assert.equal((await a.update()).changed, false)
      a.set(unread)
      assert.deepEqual((await a.update()).notices, [{ workspace, chat, action: false }])
      a.set({ latestAttentionSequence: 7, unreadCount: 2 })
      assert.deepEqual((await a.update()).notices, [])
      a.set({ actionRequired: true })
      assert.deepEqual((await a.update()).notices, [{ workspace, chat, action: true }])
      a.set({ actionRequired: false, hasUnreadError: true })
      assert.deepEqual((await a.update()).notices, [{ workspace, chat, action: true }])
      a.set({ ...read, latestAttentionSequence: 7, lastSeenAttentionSequence: 7 })
      assert.deepEqual((await a.update()).notices, [{ workspace, chat, clear: true }])
      assert.equal((await a.update()).changed, false)
      assert.deepEqual(f.local, [])
      assert.deepEqual(f.pair.errors, [])
    }
  )
  test(label + " side chat alerts stay distinct from the home chat", mac, async (t) => {
    const f = await connect(t)
    const a = alerts(f)
    a.set(unread)
    const { row, notices } = await a.update()
    assert.deepEqual(notices, [])
    const launch = await f.relay("@launch:" + JSON.stringify(sidePlan(f.room)))
    assert.equal(launch.delivery, "accepted")
    const id = f.nav.sessions.find((s) => s.workspaceId === row.id && s.id !== f.id).id
    a.set(read, id)
    const next = await a.update()
    const side = next.row.tabs.find((tab) => tab.id === id)
    assert.match(side.notice_key, /^peer:[a-f0-9]{64}$/)
    assert.notEqual(side.notice_key, row.home.notice_key)
    assert.equal(next.row.home.notice_key, row.home.notice_key)
    assert.deepEqual(next.notices, [])
    a.set(unread, id)
    assert.deepEqual((await a.update()).notices, [
      { workspace: row.id, chat: side.notice_key, action: false }
    ])
  })
}

test("a discarded or out-of-order machine snapshot never consumes an alert", mac, async (t) => {
  const f = await activeOffice(t)
  const a = alerts(f)
  a.set(read)
  const { row } = await a.update()
  a.set(unread)
  const late = await f.room.prepare(false)
  const reply = { notices: [{ workspace: "local", chat: f.id, action: true }] }
  const got = await a.update(reply)
  assert.deepEqual(got.notices, [
    { workspace: "local", chat: f.id, action: true },
    { workspace: row.id, chat: row.home.notice_key, action: false }
  ])
  assert.throws(late.apply)
  assert.deepEqual((await a.update()).notices, [])
})

test(
  "the global sidebar limit defers the remote event and reading it elsewhere supersedes it",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = alerts(f)
    a.set(read)
    const { row } = await a.update()
    const full = {
      notices: Array.from({ length: 64 }, (_, i) => ({
        workspace: "local",
        chat: "chat" + i,
        action: false
      }))
    }
    a.set(unread)
    assert.equal((await a.update(full)).notices.length, 64)
    const pending = await a.update()
    assert.equal(pending.changed, true)
    assert.deepEqual(pending.notices, [
      { workspace: row.id, chat: row.home.notice_key, action: false }
    ])
    assert.equal((await a.update()).changed, false)
    a.set({ actionRequired: true })
    assert.equal((await a.update(full)).notices.length, 64)
    a.set(fresh)
    assert.deepEqual((await a.update()).notices, [
      { workspace: row.id, chat: row.home.notice_key, clear: true }
    ])
  }
)

test(
  "a hidden chat withdraws pending notices and returns with a silent baseline",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = alerts(f)
    a.set(read)
    const { row } = await a.update()
    a.set(unread)
    await a.update({ extra: "a".repeat(1024 * 1024) })
    a.set({ hidden: true })
    const hidden = await a.update()
    assert.equal(hidden.row?.home?.notice_key, undefined)
    assert.deepEqual(hidden.notices, [])
    a.set({ hidden: false, actionRequired: true })
    const shown = await a.update()
    assert.deepEqual(shown.notices, [])
    assert.equal(shown.row.home.notice_key, row.home.notice_key)
  }
)

test("a connected chat update is delivered when the local sidebar is unchanged", mac, async (t) => {
  const f = await activeOffice(t)
  const a = alerts(f)
  a.set(read)
  const { row } = await a.update()
  a.set(unread)
  const room = { key: f.key, name: "Office", client: f.room }
  const refresh = fleetSidebar(
    new Map([[f.key, room]]),
    () => {},
    new AbortController().signal,
    () => 50
  )
  const reply = { route: "@sidebar", ok: true, unchanged: true, through: 7 }
  let result = refresh(reply)
  for (let i = 0; i < 100 && !result.machine_page; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    result = refresh(reply)
  }
  assert.equal(result.unchanged, true)
  assert.equal(result.machine_page?.key, f.key)
  assert.deepEqual(result.notices, [
    { workspace: row.id, chat: row.home.notice_key, action: false }
  ])
  assert.deepEqual(refresh(reply), reply)
})

test(
  "an older remote read position neither resets the alert baseline nor keeps the sidebar refreshing",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const a = alerts(f)
    a.set(read)
    const { row } = await a.update()
    a.set(unread)
    assert.deepEqual((await a.update()).notices, [
      { workspace: row.id, chat: row.home.notice_key, action: false }
    ])
    a.set(read)
    assert.deepEqual((await a.update()).notices, [])
    assert.equal((await a.update()).changed, false)
    a.set(unread)
    assert.deepEqual((await a.update()).notices, [])
    a.set(fresh)
    assert.deepEqual((await a.update()).notices, [
      { workspace: row.id, chat: row.home.notice_key, clear: true }
    ])
  }
)
