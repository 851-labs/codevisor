import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

const info = { id: "local", name: "private machine" }
const observed = Date.parse(later)
const working = {
  status: "working",
  mark: "working",
  home: "working",
  working_since_ms: Date.parse(createdAt)
}
const unread = { id: "side", mark: "unread" }

test("poll returns immediately and coalesces cursor and navigation reads", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  f.time.now = Date.parse(createdAt)
  const cursor = f.begin()
  f.waiting()

  const listing = busy(navigation)
  await cursor({ cursor: listing.eventCursor })
  const navigationRead = f.take("navigation")
  f.waiting()

  f.time.now = observed
  await navigationRead(listing)
  f.time.now++
  f.snapshot(listing.eventCursor, [{ id: "workspace", tabs: [], ...working }], observed)
  await f.unchanged(listing.eventCursor)
})

test("poll skips navigation at startup and at the cursor of a newer listing", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  await f.unchanged(navigation.eventCursor)

  const probe = navigation.eventCursor + 1
  const listing = { ...navigation, eventCursor: probe + 1 }
  await f.refresh(listing, [], probe)
  await f.unchanged(listing.eventCursor)
})

test("a cursor behind the last accepted listing fails without reading navigation", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const listing = busy(navigation)
  await f.refresh(listing, [{ id: "workspace", tabs: [], ...working }])

  const cursor = f.begin()
  await cursor({ cursor: navigation.eventCursor })
  f.failed()
  await f.refresh({ ...navigation, eventCursor: listing.eventCursor }, [])
  await f.unchanged(listing.eventCursor)
})

test("a listing behind the probe leaves the previous cursor available for retry", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const stale = busy(navigation)
  const reply = await f.load(stale.eventCursor + 1)
  await reply(stale)
  f.failed()

  await f.refresh(navigation, [])
  await f.unchanged(navigation.eventCursor)
})

for (const path of ["events/cursor", "navigation"]) {
  test(`a failed ${path} read exposes no details and forces a full reload once`, async (t) => {
    const navigation = busy(chat().navigation)
    const f = fixture(t, navigation)
    let reply
    if (path === "events/cursor") reply = f.begin()
    else reply = await f.load(navigation.eventCursor + 1)
    await reply(new Error("private title and private-auth"))
    f.failed()

    await f.refresh(navigation, [{ id: "workspace", tabs: [], ...working }])
    await f.unchanged(navigation.eventCursor)
  })
}

test("invalid event and listing cursors cannot become the next checkpoint", async (t) => {
  const { navigation } = chat()
  const f = fixture(t, navigation)
  const next = navigation.eventCursor + 1
  for (const cursor of [undefined, -1, String(next), next + 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const probe = f.begin()
    await probe({ cursor })
    f.failed()

    const reply = await f.load(next)
    await reply({ ...navigation, eventCursor: cursor })
    f.failed()
  }
  await f.refresh(navigation, [])
})

test("chat and workspace marks change independently and clear together", async (t) => {
  const navigation = twoChats()
  const f = fixture(t, navigation)
  const running = busy(navigation)
  running.sessions[1].unreadCount = 1
  await f.refresh(running, [{ id: "workspace", tabs: [unread], ...working }])

  const approval = advance(navigation, running.eventCursor)
  Object.assign(approval.sessions[0], { actionRequired: true, actionRequiredKind: "approval" })
  approval.sessions[1].hasUnreadError = true
  await f.refresh(approval, [
    {
      id: "workspace",
      status: "approval",
      mark: "approval",
      home: "actionRequired",
      tabs: [{ id: "side", mark: "error" }]
    }
  ])

  await f.refresh(advance(navigation, approval.eventCursor), [])
})

test("a terminal-only workspace reports working and clears on idle", async (t) => {
  const navigation = terminalOnly()
  const f = fixture(t, navigation)
  const idle = advance(navigation)
  const quiet = { id: "workspace", tabs: [{ id: "terminal:shell", detail: "idle" }] }
  await f.refresh(idle, [quiet])

  const running = advance(idle)
  running.panes[0].terminalActivity = "working"
  await f.refresh(running, [
    {
      id: "workspace",
      status: "working",
      mark: "working",
      tabs: [{ id: "terminal:shell", detail: "working" }]
    }
  ])
  await f.refresh(advance(idle, running.eventCursor), [quiet])
})

test("a moved terminal cannot make its new workspace look busy", async (t) => {
  const navigation = terminalOnly()
  navigation.workspaces.push({ ...navigation.workspaces[0], id: "other" })
  navigation.panes.push({
    ...navigation.panes[0],
    id: "moved",
    resourceId: "other-pty",
    workspaceId: "other"
  })
  const f = fixture(t, navigation)

  const moved = advance(navigation)
  Object.assign(moved.panes[1], { workspaceId: "workspace", terminalActivity: "working" })
  await f.refresh(moved, [{ id: "workspace", tabs: [{ id: "terminal:shell", detail: "idle" }] }])
})

test("register replaces a ready snapshot with the approved home at the same cursor", async (t) => {
  const { initial, listing } = launch()
  const f = fixture(t, initial)
  const reply = await f.load(listing.eventCursor)
  await reply(listing)

  f.approve(listing)
  await f.refresh(listing, [{ id: "workspace", tabs: [], ...working }])
  await f.unchanged(listing.eventCursor)

  const changed = advance(listing)
  Object.assign(changed.sessions[0], { sidebarState: "idle", unreadCount: 1 })
  await f.refresh(changed, [{ id: "workspace", tabs: [], mark: "unread", home: "unread" }])
})

test("register supersedes a pending read without accepting other newly listed chats", async (t) => {
  const { initial, listing } = launch()
  const f = fixture(t, initial)
  await f.refresh(listing, [])
  const stale = advance(listing)
  const prior = await f.load(stale.eventCursor)

  f.approve(listing)
  const fresh = await f.load(listing.eventCursor)
  await prior(stale)
  f.waiting()
  await fresh(listing)
  f.snapshot(listing.eventCursor, [{ id: "workspace", tabs: [], ...working }])
  await f.unchanged(listing.eventCursor)
})

test("a late failure cannot replace the approved result or force a reload", async (t) => {
  const { initial, listing } = launch()
  const f = fixture(t, initial)
  const prior = await f.load(listing.eventCursor)
  f.approve(listing)
  const fresh = await f.load(listing.eventCursor)
  await fresh(listing)
  await prior(new Error("private-auth"))

  f.snapshot(listing.eventCursor, [{ id: "workspace", tabs: [], ...working }])
  await f.unchanged(listing.eventCursor)
})

test("register keeps previously approved workspaces in the next snapshot", async (t) => {
  const navigation = terminalOnly()
  Object.assign(navigation.workspaces[0], { id: "existing", sidebarPosition: "b" })
  navigation.panes[0].workspaceId = "existing"
  const f = fixture(t, navigation)

  const { listing } = launch()
  listing.workspaces[0].sidebarPosition = "a"
  listing.workspaces.push(...navigation.workspaces)
  listing.panes.push({ ...navigation.panes[0], terminalActivity: "done" })
  f.approve(listing)
  await f.refresh(listing, [
    { id: "workspace", tabs: [], ...working },
    { id: "existing", tabs: [{ id: "terminal:shell", detail: "done" }] }
  ])
})

for (const { reason, collection, patch } of [
  { reason: "workspace", collection: "workspaces", patch: { createdAt: later } },

  { reason: "checkout", collection: "checkouts", patch: { createdAt: later } },

  { reason: "session", collection: "sessions", patch: { createdAt: later } },

  { reason: "chat pane", collection: "panes", patch: { id: "different-pane" } },

  { reason: "chat pane reusing its ID", collection: "panes", patch: { createdAt: later } }
]) {
  test(`a replacement ${reason} cannot supply home or workspace activity`, async (t) => {
    const { navigation } = chat()
    const f = fixture(t, navigation)
    const changed = busy(navigation)
    Object.assign(changed[collection][0], patch)
    await f.refresh(changed, [])
  })
}

test("a chat with no checkout cannot gain one during refresh", async (t) => {
  const { navigation } = chat()
  const initial = structuredClone(navigation)
  delete initial.panes[0].checkoutId
  delete initial.sessions[0].checkoutId
  delete initial.workspaces[0].defaultCheckoutId
  const f = fixture(t, initial)
  await f.refresh(busy(navigation), [])
})

test("a chat outside the checkout root cannot hide a replacement checkout", async (t) => {
  const { navigation } = chat()
  navigation.sessions[0].cwd = "/other"
  const f = fixture(t, navigation)
  const changed = busy(navigation)
  changed.checkouts[0].createdAt = later
  await f.refresh(changed, [])
})

test("a new checkout at the same path cannot revive marks from a retired checkout", async (t) => {
  const navigation = twoChats()
  const f = fixture(t, navigation)
  const changed = busy(navigation)
  changed.sessions[1].unreadCount = 1
  const [original] = changed.checkouts
  changed.checkouts.push({ ...original, id: "new-checkout", createdAt: later })
  original.retiredAt = later
  await f.refresh(changed, [])
})

test("replacing a side chat leaves the approved home working", async (t) => {
  const navigation = twoChats()
  const f = fixture(t, navigation)
  const changed = busy(navigation)
  Object.assign(changed.sessions[1], { createdAt: later, unreadCount: 1 })
  await f.refresh(changed, [{ id: "workspace", tabs: [], ...working }])
})

test("promoting a known side chat cannot transfer its activity to the original home", async (t) => {
  const navigation = twoChats()
  const f = fixture(t, navigation)
  const promoted = advance(navigation)
  promoted.workspaces[0].mainSessionId = "side"
  promoted.sessions[1].sidebarState = "inProgress"
  await f.refresh(promoted, [])
})

test("an equal replacement route object loses only that chat's marks", async (t) => {
  const navigation = twoChats()
  const f = fixture(t, navigation)
  const listing = busy(navigation)
  listing.sessions[1].unreadCount = 1
  const reply = await f.load(listing.eventCursor)
  f.routes.set(sessionId, { ...f.routes.get(sessionId) })
  await reply(listing)
  f.snapshot(listing.eventCursor, [{ id: "workspace", tabs: [unread] }])

  f.routes.set("side", { ...f.routes.get("side") })
  await f.refresh(advance(listing), [])
})

test("a workspace without a main cannot inherit another closed chat's mark", async (t) => {
  const { navigation } = chat()
  delete navigation.workspaces[0].mainSessionId
  navigation.panes = []
  const f = fixture(t, navigation)
  const original = advance(navigation)
  original.sessions[0].unreadCount = 1
  await f.refresh(original, [{ id: "workspace", tabs: [], mark: "unread" }])

  const changed = advance(original)
  changed.sessions[0].id = "replacement"
  await f.refresh(changed, [])

  const moved = advance(original, changed.eventCursor)
  moved.checkouts[0].createdAt = later
  await f.refresh(moved, [])
})

for (const { reason, collection, patch } of [
  { reason: "workspace", collection: "workspaces", patch: { createdAt: later } },

  { reason: "pane", collection: "panes", patch: { createdAt: later } },

  { reason: "terminal resource", collection: "panes", patch: { resourceId: "other-pty" } },

  { reason: "checkout binding", collection: "panes", patch: { checkoutId: "other-checkout" } },

  { reason: "checkout reusing its ID", collection: "checkouts", patch: { createdAt: later } }
]) {
  test(`a replacement ${reason} cannot supply terminal or workspace activity`, async (t) => {
    const navigation = terminalOnly()
    const f = fixture(t, navigation)
    const changed = advance(navigation)
    changed.panes[0].terminalActivity = "working"
    Object.assign(changed[collection][0], patch)
    await f.refresh(changed, [])
  })
}

function advance(navigation, through = navigation.eventCursor) {
  const listing = structuredClone(navigation)
  listing.eventCursor = through + 1
  return listing
}

function busy(navigation) {
  const listing = advance(navigation)
  Object.assign(listing.sessions[0], { sidebarState: "inProgress", workingStartedAt: createdAt })
  return listing
}

function twoChats() {
  const { navigation } = chat()
  navigation.sessions.push({ ...navigation.sessions[0], id: "side", auth: "private-auth" })
  navigation.panes.push({ ...navigation.panes[0], id: "side-pane", resourceId: "side" })
  return navigation
}

function launch() {
  const navigation = twoChats()
  const initial = { ...navigation, workspaces: [], sessions: [], panes: [] }
  const listing = busy(navigation)
  listing.panes[0].id = sessionId
  listing.sessions[1].unreadCount = 1
  return { initial, listing }
}

function terminalOnly() {
  const { navigation } = chat()
  delete navigation.workspaces[0].mainSessionId
  navigation.sessions = []
  navigation.checkouts.push({ ...navigation.checkouts[0], id: "other-checkout", path: "/other" })
  Object.assign(navigation.panes[0], {
    id: "shell",
    paneType: "terminal",
    resourceKind: "terminal",
    resourceId: "private-pty",
    resourceServerId: info.id,
    title: "private title",
    liveTitle: "private command",
    metadata: JSON.stringify({ auth: "private-auth" }),
    terminalActivity: "idle"
  })
  return navigation
}

function fixture(t, navigation) {
  const { routes, ...view } = projectNavigation(info, navigation)
  const { get, post, take } = transport(t)
  const time = { now: observed }
  const clock = () => time.now
  const options = { navigation, info, view, routes, verifyTab, get, post, clock }
  const { poll, register } = watchSidebar(options)

  function approve(listing) {
    const fresh = projectNavigation(info, listing)
    const row = fresh.workspaces.find((workspace) => workspace.home?.id === sessionId)
    routes.set(row.home.id, fresh.routes.get(row.home.id))
    register({ ...row, tabs: [] }, listing)
  }

  return { routes, time, approve, ...reader(poll, take, time) }
}

function reader(poll, take, time) {
  function waiting() {
    assert.deepEqual(poll(), { route: "@sidebar", ok: true, waiting: true })
  }

  function begin() {
    waiting()
    return take("events/cursor")
  }

  async function load(cursor) {
    const probe = begin()
    await probe({ cursor })
    return take("navigation")
  }

  function expectReply(fields) {
    const wire = JSON.stringify(poll())
    assert.doesNotMatch(wire, /private|title|auth|native-thread|\/project/i)
    assert.deepEqual(JSON.parse(wire), { route: "@sidebar", ...fields })
  }

  function snapshot(through, sidebar, observedAt = time.now) {
    expectReply({ ok: true, through, sidebar, observed_ms: observedAt })
  }

  async function refresh(listing, sidebar, cursor = listing.eventCursor) {
    const reply = await load(cursor)
    await reply(listing)
    snapshot(listing.eventCursor, sidebar)
  }

  async function unchanged(through) {
    const probe = begin()
    await probe({ cursor: through })
    expectReply({ ok: true, unchanged: true, through, observed_ms: time.now })
  }

  const failed = () => expectReply({ ok: false })
  return { take, waiting, begin, load, snapshot, refresh, unchanged, failed }
}

function transport(t) {
  const reads = []
  const writes = []
  const pending = new Set()
  const requests = () => reads.map((read) => read.args)

  t.after(async () => {
    const unanswered = [...pending]
    for (const read of unanswered) read.reject(new Error("Unanswered sidebar read"))
    await Promise.allSettled(unanswered.map((read) => read.promise))
    assert.deepEqual(writes, [])
    assert.deepEqual(requests(), [])
    assert.equal(unanswered.length, 0)
  })

  function get(...args) {
    const response = Promise.withResolvers()
    pending.add(response)
    reads.push({ args, response })
    return response.promise
  }

  function take(path) {
    assert.deepEqual(requests(), [[path]])
    const { response } = reads.shift()
    const finish = () => pending.delete(response)
    const delivered = response.promise.then(finish, finish)
    return (value) => {
      if (value instanceof Error) response.reject(value)
      else response.resolve(value)
      return delivered
    }
  }

  const post = (...args) => writes.push(args)
  return { get, post, take }
}
