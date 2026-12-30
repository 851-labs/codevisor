import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { advanceNotice, noticeSnapshot } from "./chat-notices.mjs"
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

function notices(initial = {}) {
  const session = {
    ...chat().navigation.sessions[0],
    latestAttentionSequence: 7,
    lastSeenAttentionSequence: 7,
    unreadCount: 0,
    ...initial
  }
  const previous = { notice: noticeSnapshot(session) }
  return (change) => {
    Object.assign(session, change)
    return advanceNotice(previous, { notice: noticeSnapshot(session) })
  }
}

for (const flag of ["actionRequired", "hasUnreadError"]) {
  test(`${flag} rising signals once without a sequence increment or unread messages`, () => {
    const update = notices()
    assert.deepEqual(update({ [flag]: true }), { action: true })
    assert.equal(update({}), undefined)
    assert.equal(update({ latestAttentionSequence: 8 }), undefined)
    assert.deepEqual(update({ [flag]: false }), { clear: true })
    assert.equal(update({}), undefined)
  })

  test(`${flag} rising takes priority over a simultaneous finish`, () => {
    const update = notices()
    assert.deepEqual(update({ [flag]: true, latestAttentionSequence: 8, unreadCount: 1 }), {
      action: true
    })
    assert.equal(update({ [flag]: false }), undefined)
  })
}

test("each action flag can rise while the other remains set", () => {
  const update = notices({ actionRequired: true })
  assert.deepEqual(update({ hasUnreadError: true }), { action: true })
  assert.equal(update({ actionRequired: false }), undefined)
  assert.deepEqual(update({ actionRequired: true }), { action: true })
  assert.equal(update({ hasUnreadError: false }), undefined)
  assert.deepEqual(update({ actionRequired: false }), { clear: true })
})

test("plan approval alone neither announces nor prevents clearing", () => {
  const update = notices()
  assert.equal(update({ pendingPlanApproval: true, latestAttentionSequence: 8 }), undefined)
  assert.deepEqual(update({ latestAttentionSequence: 9, unreadCount: 1 }), { action: false })
  assert.deepEqual(update({ unreadCount: 0 }), { clear: true })
  assert.equal(update({ pendingPlanApproval: false }), undefined)
})

test("a finish requires both a new sequence and a transition from zero unread", () => {
  const update = notices()
  assert.equal(update({ unreadCount: 1 }), undefined)
  assert.equal(update({ latestAttentionSequence: 8, unreadCount: 2 }), undefined)
  assert.deepEqual(update({ unreadCount: 0 }), { clear: true })
  assert.equal(update({ latestAttentionSequence: 9 }), undefined)
  assert.deepEqual(
    update({ latestAttentionSequence: 10, lastSeenAttentionSequence: 10, unreadCount: 2 }),
    { action: false }
  )
})

test("a standing action does not turn a new finish into another action", () => {
  const update = notices({ actionRequired: true })
  assert.deepEqual(update({ latestAttentionSequence: 8, unreadCount: 1 }), { action: false })
  assert.equal(update({ unreadCount: 0 }), undefined)
})

test("regressing either sequence cannot announce, clear or replace the baseline", () => {
  const update = notices({ latestAttentionSequence: 9 })
  assert.equal(update({ latestAttentionSequence: 8, actionRequired: true }), undefined)
  assert.equal(update({ latestAttentionSequence: 10, lastSeenAttentionSequence: 6 }), undefined)
  assert.deepEqual(update({ latestAttentionSequence: 9, lastSeenAttentionSequence: 7 }), {
    action: true
  })
  assert.equal(update({ lastSeenAttentionSequence: 6, actionRequired: false }), undefined)
  assert.deepEqual(update({ lastSeenAttentionSequence: 7 }), { clear: true })
})

for (const [field, value] of Object.entries({
  _meta: { hidden: true },
  metadata: { private: true },
  partial: true,
  isDetached: true,
  isArchived: true,
  archivedAt: "2026-05-02T16:45:01.000Z"
})) {
  test(`${field} changes reset notice history without replay`, () => {
    const update = notices()
    assert.equal(update({ [field]: value, actionRequired: true }), undefined)
    assert.equal(update({ latestAttentionSequence: 8, unreadCount: 1 }), undefined)
    assert.equal(update({ [field]: undefined }), undefined)
    assert.deepEqual(update({ hasUnreadError: true }), { action: true })
    assert.equal(
      update({ [field]: value, unreadCount: 0, actionRequired: false, hasUnreadError: false }),
      undefined
    )
    assert.equal(update({ [field]: undefined }), undefined)
  })
}

test("sidebar only signals new activity once and clears it when read", async () => {
  const { target, read, update } = fixture()
  assert.equal((await read()).unchanged, true)
  assert.deepEqual(await update({}), [])
  assert.deepEqual(await update({ latestAttentionSequence: 8 }), [])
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
  assert.deepEqual(
    await update({ latestAttentionSequence: 8, metadata: { private: true }, actionRequired: true }),
    []
  )
  assert.deepEqual(await update({ metadata: {} }), [])
  assert.deepEqual(
    await update({ latestAttentionSequence: 9, partial: true, hasUnreadError: true }),
    []
  )
  assert.deepEqual(await update({ partial: false }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 10 }), [])
  assert.deepEqual(await update({ unreadCount: 0, actionRequired: false, hasUnreadError: false }), [
    { ...target, clear: true }
  ])
  assert.deepEqual(await update({ latestAttentionSequence: 11, unreadCount: 1 }), [
    { ...target, action: false }
  ])
})

test("notification sequences cannot move backwards or replay seen messages", async () => {
  const { target, current, read, update } = fixture()
  assert.deepEqual(await update({ latestAttentionSequence: 9, lastSeenAttentionSequence: 9 }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 8, lastSeenAttentionSequence: 6 }), [])
  assert.deepEqual(await update({ latestAttentionSequence: 9, lastSeenAttentionSequence: 8 }), [])
  current.eventCursor -= 1
  assert.equal((await read()).ok, false)
  current.eventCursor += 1
  assert.deepEqual(await update({ latestAttentionSequence: 10, lastSeenAttentionSequence: 9 }), [])
  assert.deepEqual(await update({ unreadCount: 0 }), [{ ...target, clear: true }])
  assert.deepEqual(await update({ latestAttentionSequence: 11, unreadCount: 1 }), [
    { ...target, action: false }
  ])
})

test("attention from a replaced workspace, pane or session cannot trigger a notification", async () => {
  for (const key of ["sessions", "workspaces", "panes"]) {
    const { current, update } = fixture()
    current[key][0].createdAt = "2026-05-02T16:45:01.000Z"
    assert.deepEqual(await update({ latestAttentionSequence: 9 }), [])
    assert.deepEqual(await update({ actionRequired: true }), [])
  }
})

test("notification inputs require public workspace chats and complete attention counts", () => {
  const { session } = fixture()
  assert.deepEqual(noticeSnapshot(session), {
    through: 7,
    seen: 6,
    unread: true,
    action: false,
    unreadCount: 1,
    actionRequired: false,
    hasUnreadError: false
  })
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
