import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { noticeSnapshot } from "./chat-notices.mjs"
import { chat } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

function fixture() {
  const { navigation } = chat()
  Object.assign(navigation.sessions[0], {
    latestAttentionSequence: 7,
    lastSeenAttentionSequence: 6,
    unreadCount: 1
  })
  const info = { id: "local", name: "Mac" }
  const { routes, ...view } = projectNavigation(info, navigation)
  const current = structuredClone(navigation)
  const session = current.sessions[0]
  const target = { workspace: session.workspaceId, chat: session.id }
  const { poll } = watchSidebar({
    navigation,
    info,
    view,
    routes,
    verifyTab,
    get: async (path) => {
      if (path === "events/cursor") return { cursor: current.eventCursor }
      assert.equal(path, "navigation")
      return current
    }
  })
  async function read() {
    assert.equal(poll().waiting, true)
    await setImmediate()
    return poll()
  }
  async function update(change) {
    Object.assign(session, change)
    current.eventCursor++
    const reply = await read()
    assert.equal(reply.ok, true)
    return reply.notices ?? []
  }
  return { current, session, target, read, update }
}

test("sidebar only signals new activity once and clears it when read", async () => {
  const { target, read, update } = fixture()
  assert.equal((await read()).unchanged, true)
  assert.deepEqual(await update({}), [])
  assert.deepEqual(await update({ latestAttentionSequence: 8 }), [{ ...target, action: false }])
  assert.deepEqual(await update({ title: "edited" }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 9, actionRequired: true }), [
    { ...target, action: true }
  ])
  assert.deepEqual(
    await update({ latestAttentionSequence: 10, actionRequired: false, hasUnreadError: true }),
    [{ ...target, action: true }]
  )
  assert.deepEqual(
    await update({ lastSeenAttentionSequence: 10, unreadCount: 0, hasUnreadError: false }),
    [{ ...target, clear: true }]
  )
  assert.deepEqual(await update({}), [])
})

test("sidebar suppresses private, partial and unseen history when visibility recovers", async () => {
  const { target, update } = fixture()
  assert.deepEqual(await update({ latestAttentionSequence: 8, metadata: { private: true } }), [])
  assert.deepEqual(await update({ metadata: {} }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 9, partial: true }), [])
  assert.deepEqual(await update({ partial: false }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 10 }), [{ ...target, action: false }])
})

test("notification sequences cannot move backwards or replay seen messages", async () => {
  const { target, current, read, update } = fixture()
  assert.deepEqual(await update({ latestAttentionSequence: 9, lastSeenAttentionSequence: 9 }), [
    { ...target, clear: true }
  ])
  assert.deepEqual(await update({ latestAttentionSequence: 8, lastSeenAttentionSequence: 6 }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 9, lastSeenAttentionSequence: 8 }), [])
  current.eventCursor -= 1
  assert.equal((await read()).ok, false)
  current.eventCursor += 1
  assert.deepEqual(await update({ latestAttentionSequence: 10, lastSeenAttentionSequence: 9 }), [
    { ...target, action: false }
  ])
})

test("attention from a replaced workspace, pane or session cannot trigger a notification", async () => {
  for (const key of ["sessions", "workspaces", "panes"]) {
    const { current, update } = fixture()
    current[key][0].createdAt = "2026-05-02T16:45:01.000Z"
    assert.deepEqual(await update({ latestAttentionSequence: 9 }), [])
  }
})

test("notification inputs require public workspace chats and complete attention counts", () => {
  const { session } = fixture()
  assert.deepEqual(noticeSnapshot(session), { through: 7, seen: 6, unread: true, action: false })
  for (const change of [
    { unreadCount: 1.5 },
    { latestAttentionSequence: 5 },
    { lastSeenAttentionSequence: -1 },
    { hasUnreadError: null },
    { actionRequired: "no" },
    { origin: "other" },
    { botId: "abc" },
    { isArchived: true },
    { isDetached: true },
    { _meta: { hidden: true } }
  ]) {
    assert.equal(noticeSnapshot({ ...session, ...change }), undefined)
  }
})
