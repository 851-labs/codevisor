import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { chat, later } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

const info = { id: "local", name: "Mac" }
const readerLimit = 2 ** 20

function listingFor(count) {
  const { navigation } = chat()
  const [workspace] = navigation.workspaces
  const [checkout] = navigation.checkouts
  const [session] = navigation.sessions
  const [pane] = navigation.panes
  const listing = { ...navigation, workspaces: [], checkouts: [], sessions: [], panes: [] }
  for (let i = 0; i < count; i++) {
    const key = String(i).padStart(3, "0")
    const id = "chat-" + key
    const workspaceId = i < 64 ? "workspace-000" : "workspace-" + key
    const checkoutId = "checkout-" + workspaceId
    const path = "/" + workspaceId
    if (i === 0 || i >= 64) {
      listing.workspaces.push({
        ...workspace,
        id: workspaceId,
        mainSessionId: id,
        defaultCheckoutId: checkoutId,
        rootDirectory: path
      })
      listing.checkouts.push({ ...checkout, id: checkoutId, path })
    }
    listing.panes.push({ ...pane, id: "pane-" + key, workspaceId, checkoutId, resourceId: id })
    listing.sessions.push({
      ...session,
      id,
      workspaceId,
      checkoutId,
      cwd: path,
      latestAttentionSequence: 7,
      lastSeenAttentionSequence: 7,
      unreadCount: 0
    })
  }
  return listing
}

function fixture(count, mirror) {
  const navigation = listingFor(count)
  const { routes, ...view } = projectNavigation(info, navigation)
  const listing = structuredClone(navigation)
  const { sessions } = listing
  const get = async (path) => {
    if (path === "events/cursor") return { cursor: listing.eventCursor }
    assert.equal(path, "navigation")
    return listing
  }
  const sidebar = watchSidebar({ navigation, info, view, routes, verifyTab, get, mirror })
  for (const session of sessions) {
    session.latestAttentionSequence++
    session.unreadCount = 1
  }
  listing.eventCursor++

  async function read(watch) {
    assert.equal(sidebar.poll(watch).waiting, true)
    await setImmediate()
    const reply = sidebar.poll()
    assert.equal(reply.ok, true)
    assert.equal(reply.through, listing.eventCursor)
    assert.ok(Buffer.byteLength(JSON.stringify(reply)) + 1 < readerLimit)
    if (reply.notices) {
      assert.ok(reply.notices.length <= 64)
      assert.ok(!reply.unchanged)
    }
    return reply
  }
  const targets = sessions.map(({ workspaceId: workspace, id }) => ({ workspace, chat: id }))
  const finished = targets.map((target) => ({ ...target, action: false }))
  return { sidebar, routes, listing, sessions, read, targets, finished }
}

const watch = () => async () => () => ({ bot_list: "desk", bots: [] })

test("poll drains notices once at a fixed cursor alongside marks and bot activity", async () => {
  const { read, finished } = fixture(130)
  const first = await read()
  assert.deepEqual(first.notices, finished.slice(0, 64))

  const second = await read(watch)
  assert.equal(second.bot_list, "desk")
  assert.deepEqual(second.sidebar, first.sidebar)
  assert.deepEqual(second.notices, finished.slice(64, 128))
  assert.deepEqual((await read()).notices, finished.slice(128))

  const idle = await read()
  assert.equal(idle.unchanged, true)
  assert.equal(idle.notices, undefined)
})

test("queued clears and actions replace earlier notices ahead of fresh activity", async () => {
  const { read, listing, sessions, targets, finished } = fixture(67)
  await read()
  for (const session of sessions.slice(0, 64)) session.actionRequired = true
  Object.assign(sessions[64], { lastSeenAttentionSequence: 8, unreadCount: 0 })
  sessions[65].hasUnreadError = true
  listing.eventCursor++

  const actions = targets.slice(0, 64).map((target) => ({ ...target, action: true }))
  const next = await read()
  assert.deepEqual(next.notices, [
    { ...targets[64], clear: true },
    { ...targets[65], action: true },
    finished[66],
    ...actions.slice(0, 61)
  ])
  assert.deepEqual((await read()).notices, actions.slice(61))
  assert.equal((await read()).unchanged, true)
})

test("hidden, regressed and retired notices stay suppressed through recovery", async () => {
  const { read, listing, sessions, routes, sidebar, finished } = fixture(75)
  await read()
  const original = structuredClone(listing)
  assert.equal(sidebar.poll().waiting, true)
  await setImmediate()

  sessions[64].metadata = { private: true }
  sessions[65].latestAttentionSequence = 7
  sessions[66].createdAt = later
  listing.panes[67].createdAt = later

  const workspace = listing.workspaces.find((row) => row.id === sessions[68].workspaceId)
  const checkout = listing.checkouts.find((row) => row.id === sessions[69].checkoutId)
  workspace.createdAt = later
  checkout.retiredAt = later

  const route = routes.get(sessions[70].id)
  routes.set(route.id, { ...route })
  sidebar.remove(sessions[71].workspaceId)
  const fresh = projectNavigation(info, listing)
  sidebar.register(
    fresh.workspaces.find((row) => row.id === sessions[72].workspaceId),
    listing
  )
  sessions[73].partial = true
  listing.eventCursor++
  assert.deepEqual((await read()).notices, [finished[74]])

  routes.set(route.id, route)
  original.sessions[67].actionRequired = true
  original.eventCursor = listing.eventCursor + 1
  Object.assign(listing, original)
  assert.equal((await read()).notices, undefined)
  assert.equal((await read()).unchanged, true)
})

test("an unchanged cursor still rechecks pending chats against the current listing", async () => {
  const { read, listing, sessions, finished } = fixture(69)
  await read()
  sessions[64].hidden = true
  listing.panes[65].retiredAt = later
  sessions[66].deletedAt = later
  sessions[67].isArchived = true
  assert.deepEqual((await read()).notices, [finished[68]])
  assert.equal((await read()).unchanged, true)
})

test("failed probes and partial listings defer the backlog until verified", async () => {
  const { sidebar, read, listing, finished } = fixture(65)
  await read()
  listing.eventCursor--
  assert.equal(sidebar.poll().waiting, true)
  await setImmediate()
  assert.deepEqual(sidebar.poll(), { route: "@sidebar", ok: false })

  listing.eventCursor++
  listing.deleted = {}
  assert.equal((await read()).notices, undefined)
  delete listing.deleted
  assert.deepEqual((await read()).notices, [finished[64]])
})

test("poll defers notices that would overflow the reader after sidebar placement", async () => {
  let active = true
  const mirror = {
    ready: () => false,
    active: () => active,
    observe: async () => (_listing, reply) => {
      active = false
      reply.layout = { revision: "" }
      const pair = { ...reply, notices: finished.slice(0, 2) }
      const remaining = readerLimit - Buffer.byteLength(JSON.stringify(pair)) - 1
      reply.layout.revision = "x".repeat(remaining)
    }
  }
  const { read, finished } = fixture(3, mirror)
  assert.deepEqual((await read()).notices, finished.slice(0, 1))
  assert.deepEqual((await read()).notices, finished.slice(1))
  assert.equal((await read()).unchanged, true)
})

test("additional activity preserves an unreported finish until read", async () => {
  const { read, listing, sessions, finished } = fixture(66)
  await read()
  Object.assign(sessions[64], { latestAttentionSequence: 9, unreadCount: 2 })
  Object.assign(sessions[65], { latestAttentionSequence: 9, lastSeenAttentionSequence: 8 })
  listing.eventCursor++
  assert.deepEqual((await read()).notices, [finished[64]])
  assert.equal((await read()).unchanged, true)
})
