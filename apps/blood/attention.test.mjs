import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

const info = { id: "local", machineId: "local-mac", kind: "local" }
const rejected = { route: "@attention", ok: false }
const sideId = "3417aef8-2e56-4a23-88ca-d10b0206c57f"

function listing() {
  const { navigation } = chat()
  Object.assign(navigation.sessions[0], {
    latestAttentionSequence: 7,
    lastSeenAttentionSequence: 7,
    unreadCount: 0
  })
  return navigation
}

function withSide(navigation) {
  navigation.sessions.push({ ...navigation.sessions[0], id: sideId, title: "Other" })
  navigation.panes.push({ ...navigation.panes[0], id: "side", resourceId: sideId })
  return navigation
}

function request(choice, action = choice.unread ? "read" : "unread") {
  return "@attention:" + JSON.stringify({ ticket: choice.ticket, action })
}

function observe(navigation = listing(), overrides = {}) {
  const { routes, ...view } = projectNavigation(info, navigation)
  const posts = []
  const get = async (name) => {
    if (name === "events/cursor") return { cursor: navigation.eventCursor }
    assert.equal(name, "navigation")
    return structuredClone(navigation)
  }
  const attentionPost = (path, body) => {
    posts.push({ path, body })
    throw new Error("Lost receipt")
  }
  const sidebar = watchSidebar({
    info,
    routes,
    view,
    navigation,
    get,
    verifyTab,
    attentionPost,
    ...overrides
  })
  async function poll() {
    assert.equal(sidebar.poll().waiting, true)
    await setImmediate()
    const result = sidebar.poll()
    assert.equal(result.ok, true)
    return result
  }
  return { sidebar, routes, row: view.workspaces[0], posts, poll }
}

test("only a live, verified workspace owner or displayed chat tab offers an attention action", () => {
  const nav = withSide(listing())
  const { row } = observe(nav)
  const choice = row.home.attention
  assert.equal(choice.unread, false)
  assert.deepEqual(Object.keys(choice).toSorted(), ["ticket", "unread"])
  assert.notEqual(choice.ticket, row.tabs[0].attention.ticket)
  assert.equal(JSON.stringify(choice).includes(sessionId), false)
  assert.equal(observe(nav, { attentionPost: undefined }).row.home.attention, undefined)
  delete nav.workspaces[0].mainSessionId
  assert.equal(observe(nav).row.home.attention.unread, false)
  nav.workspaces[0].mainSessionId = "elsewhere"
  assert.equal(observe(nav).row.home.attention, undefined)
})

test("an error counts as unread even when another indicator masks it", async () => {
  const nav = listing()
  Object.assign(nav.sessions[0], { hasUnreadError: true, pendingPlanApproval: true })
  const { row, sidebar, poll, posts } = observe(nav)
  assert.equal(row.mark, "approval")
  const choice = row.home.attention
  assert.equal(choice.unread, true)
  nav.eventCursor++
  assert.deepEqual((await poll()).sidebar[0].attention, choice)
  nav.eventCursor++
  nav.sessions[0].latestAttentionSequence++
  const fresh = (await poll()).sidebar[0].attention
  assert.notEqual(fresh.ticket, choice.ticket)
  assert.deepEqual(await sidebar.attention(request(choice)), rejected)
  assert.deepEqual(posts, [])
})

test("a polling update offers side chat actions even with no glyph", async () => {
  const nav = withSide(listing())
  const { row, poll, sidebar } = observe(nav)
  const previous = row.tabs[0].attention
  nav.eventCursor++
  const quiet = (await poll()).sidebar[0].tabs[0]
  assert.equal(quiet.id, sideId)
  assert.deepEqual(quiet.attention, previous)
  nav.sessions[1].unreadCount = 1
  nav.eventCursor++
  const changed = (await poll()).sidebar[0].tabs[0]
  assert.equal(changed.mark, "unread")
  assert.equal(changed.attention.unread, true)
  assert.notEqual(changed.attention.ticket, previous.ticket)
  sidebar.remove("workspace")
  assert.deepEqual(await sidebar.attention(request(changed.attention)), rejected)
})

test("unsafe or absent attention fields never mint a menu command", () => {
  for (const change of [
    { latestAttentionSequence: undefined },
    { latestAttentionSequence: 1.5 },
    { latestAttentionSequence: -1 },
    { latestAttentionSequence: Number.MAX_SAFE_INTEGER + 1 },
    { lastSeenAttentionSequence: 8 },
    { lastSeenAttentionSequence: null },
    { unreadCount: "2" },
    { hasUnreadError: 1 },
    { createdByAgentId: sideId, createdByAgentMachineId: "local" }
  ]) {
    const nav = listing()
    Object.assign(nav.sessions[0], change)
    assert.equal(observe(nav).row.home.attention, undefined)
  }
})

test("untrusted requests cannot specify a session, change the offered action or smuggle a newer cursor", async () => {
  const { sidebar, row, posts } = observe()
  const choice = row.home.attention
  const valid = request(choice)
  for (const invalid of [
    null,
    "@attention:",
    "@read:" + valid.split(":")[1],
    request(choice, "read"),
    request({ ticket: sessionId }),
    valid + " ",
    valid.replace("}", ',"throughSequence":100}'),
    valid.replace("}", ',"action":"unread"}'),
    valid.replace("}", ',"id":"' + sessionId + '"}')
  ])
    assert.deepEqual(await sidebar.attention(invalid), rejected)
  assert.deepEqual(posts, [])
})

test("stale, foreign and ambiguous navigation cannot authorize a write", async () => {
  const changes = [
    (n) => n.eventCursor--,
    (n) => (n.workspaces[0].mainSessionId = sideId),
    (n) => (n.workspaces[0].isArchived = true),
    (n) => (n.panes[0].resourceServerId = "other"),
    (n) => n.panes.push({ ...n.panes[0], id: "alien", resourceId: sessionId.toUpperCase() }),
    (n) => (n.panes[0].createdAt = later),
    (n) => (n.projects[0].createdAt = later),
    (n) => (n.projects[0].locations[0].folderPath = "/different"),
    (n) => (n.checkouts[0].createdAt = later),
    (n) => (n.checkouts[0].retiredAt = later),
    (n) => (n.sessions[0].cwd = "/different"),
    (n) => n.sessions[0].latestAttentionSequence++,
    (n) => (n.sessions[0].hasUnreadError = true),
    (n) => (n.sessions[0].createdAt = later),
    (n) => n.sessions.push({ ...n.sessions[0], id: sessionId.toUpperCase() })
  ]
  for (const change of changes) {
    const nav = listing()
    const { row, sidebar, posts } = observe(nav)
    const line = request(row.home.attention)
    change(nav)
    assert.deepEqual(await sidebar.attention(line), rejected)
    assert.deepEqual(posts, [])
  }
})

test("an unknown outcome consumes its ticket, forces a fresh poll and never replays the write", async () => {
  const { sidebar, posts, poll, row } = observe()
  const line = request(row.home.attention)
  assert.deepEqual(await sidebar.attention(line), rejected)
  assert.deepEqual(await sidebar.attention(line), rejected)
  assert.deepEqual(posts, [{ path: "sessions/" + sessionId + "/unread", body: {} }])
  assert.notEqual((await poll()).sidebar[0].attention.ticket, row.home.attention.ticket)
})

test("a pending attention check cannot race a second command or target a replaced chat", async () => {
  const wait = Promise.withResolvers()
  const nav = withSide(listing())
  const { sidebar, row, posts, routes } = observe(nav, { get: () => wait.promise })
  const first = sidebar.attention(request(row.home.attention))
  const other = await sidebar.attention(request(row.tabs[0].attention))
  assert.deepEqual(other, rejected)
  routes.set(sessionId, { ...routes.get(sessionId) })
  wait.resolve(nav)
  assert.deepEqual(await first, rejected)
  assert.deepEqual(posts, [])
})

test("read at sequence zero and newer activity in a valid receipt are both supported", async () => {
  for (const latest of [0, 1]) {
    const nav = listing()
    Object.assign(nav.sessions[0], {
      unreadCount: 1,
      latestAttentionSequence: 0,
      lastSeenAttentionSequence: 0
    })
    const calls = []
    const { sidebar, row } = observe(nav, {
      attentionPost(path, body) {
        calls.push([path, body])
        return { ...nav.sessions[0], unreadCount: latest, latestAttentionSequence: latest }
      }
    })
    const choice = row.home.attention
    assert.equal(choice.unread, true)
    assert.deepEqual(await sidebar.attention(request(choice)), {
      route: "@attention",
      ok: true,
      key: choice.ticket
    })
    assert.deepEqual(calls, [["sessions/" + sessionId + "/read", { throughSequence: 0 }]])
  }
})

test("a delayed sidebar poll cannot restore a ticket consumed by an explicit write", async () => {
  const nav = listing()
  const before = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  const { sidebar, row, poll } = observe(nav, {
    async get(name) {
      if (name === "events/cursor") return { cursor: nav.eventCursor }
      assert.equal(name, "navigation")
      if (++reads === 1) {
        started.resolve()
        return before.promise
      }
      return structuredClone(nav)
    },
    attentionPost() {
      nav.sessions[0].unreadCount = 1
      nav.eventCursor++
      return structuredClone(nav.sessions[0])
    }
  })
  nav.eventCursor++
  const stale = structuredClone(nav)
  assert.ok(sidebar.poll().waiting)
  await started.promise
  const choice = row.home.attention
  assert.equal((await sidebar.attention(request(choice))).ok, true)
  const updated = await poll()
  assert.equal(updated.sidebar[0].attention.unread, true)
  assert.notEqual(updated.sidebar[0].attention.ticket, choice.ticket)
  before.resolve(stale)
  await setImmediate()
  assert.equal((await poll()).unchanged, true)
  assert.deepEqual(await sidebar.attention(request(choice)), rejected)
  assert.equal(reads, 3)
})
