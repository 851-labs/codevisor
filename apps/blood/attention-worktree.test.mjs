import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { later, sessionId, setSession } from "./delivery-fixture.mjs"
import { addSide } from "./launch-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const sideId = "af8b9497-4e5b-42bc-9b44-00e247d13a2d"
const route = "@attention"
const rejected = { route, ok: false }
const seen = {
  latestAttentionSequence: 7,
  lastSeenAttentionSequence: 7,
  unreadCount: 0,
  hasUnreadError: false,
  sidebarState: "idle"
}
const pending = { ...seen, lastSeenAttentionSequence: 5, unreadCount: 2, sidebarState: "unread" }
const manual = { ...seen, unreadCount: 1, sidebarState: "unread" }
const sideSeen = { ...seen, latestAttentionSequence: 3, lastSeenAttentionSequence: 3 }
const sideManual = { ...sideSeen, unreadCount: 1, sidebarState: "unread" }

function request(ticket, action) {
  return route + ":" + JSON.stringify({ ticket, action })
}

function ticketFor(tab, id, unread) {
  assert.equal(tab.id, id)
  const ticket = tab.attention?.ticket
  assert.equal(typeof ticket, "string")
  assert.ok(ticket.length > 0)
  assert.deepEqual(tab.attention, { ticket, unread })
  return ticket
}

async function connect(t, root, options) {
  const client = await worktree(root, options)
  t.after(() => client.close())
  return client
}

function sideChat(navigation, pages, state) {
  const { page, response } = addSide(navigation, {
    ...navigation.sessions[0],
    id: sideId,
    title: "Side chat",
    createdBy: "user"
  })
  response.pane.createdAt = page.session.createdAt
  Object.assign(page.session, state, { agentSessionId: "side-thread" })
  pages.set("/v1/sessions/" + sideId, page)
  pages.set("/v1/sessions/" + sideId + "/queue", [])
}

async function fixture(t, { main = pending, side, prepare } = {}) {
  const routes = {}
  const { root, pages, detail, files, prompts } = await localServer(t, { routes })
  const navigation = pages.get("/v1/navigation")
  const info = pages.get("/v1/info")
  setSession({ navigation, detail }, main)
  if (side) sideChat(navigation, pages, side)
  prepare?.({ navigation, detail })
  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })

  function expectPost(path, expected, respond) {
    const bodies = []
    routes["POST /v1/sessions/" + path] = (body, page) => {
      bodies.push(body)
      return respond(page)
    }
    t.after(() => assert.deepEqual(bodies, [expected], path))
  }

  const client = await connect(t, root, { live: true })
  t.after(() => assert.deepEqual(files, []))
  t.after(() => assert.deepEqual(prompts, []))
  const [row] = client.snapshot.workspaces
  return { root, client, row, navigation, detail, info, expectPost }
}

async function poll(client) {
  let reply = await client.open("@sidebar")
  while (reply.waiting) {
    await setImmediate()
    reply = await client.open("@sidebar")
  }
  assert.equal(reply.ok, true)
  return reply
}

test("only live worktrees offer attention and opening chats or polling never writes", async (t) => {
  const { root, client, row, navigation } = await fixture(t, { side: sideSeen })
  const main = ticketFor(row.home, sessionId, true)
  const side = ticketFor(row.tabs[0], sideId, false)
  assert.notEqual(main, side)
  assert.equal(typeof client.attention, "function")
  await assert.rejects(client.open(request(main, "read")))

  for (const mode of [{}, { frame: {} }, { manageHarnesses: true }]) {
    const view = await connect(t, root, mode)
    const [workspace] = view.snapshot.workspaces
    assert.equal(view.attention, undefined)
    assert.equal(workspace.home.attention, undefined)
    assert.equal(workspace.tabs[0].attention, undefined)
    assert.equal((await view.open(sessionId)).ok, true)
  }

  for (const id of [sessionId, sideId, sessionId]) {
    assert.equal((await client.open(id)).route, id)
  }
  assert.equal((await poll(client)).unchanged, true)
  navigation.eventCursor++
  assert.equal((await poll(client)).through, navigation.eventCursor)
})

test("a fallback chat conflicting with the explicit main and a browser cannot offer attention", async (t) => {
  const { row } = await fixture(t, {
    prepare({ navigation }) {
      const [workspace] = navigation.workspaces
      workspace.mainSessionId = sideId
      navigation.panes.push({
        id: "browser",
        providerId: "codevisor",
        paneType: "browser",
        workspaceId: workspace.id
      })
    }
  })
  assert.equal(row.home.id, sessionId)
  assert.equal(row.home.attention, undefined)
  assert.equal(row.tabs[0].kind, "browser")
  assert.equal(row.tabs[0].attention, undefined)
})

test("a read consumes its ticket before concurrent and subsequent activations", async (t) => {
  const { client, row, expectPost } = await fixture(t)
  const ticket = ticketFor(row.home, sessionId, true)
  const raw = request(ticket, "read")
  expectPost(sessionId + "/read", { throughSequence: 7 }, ({ detail }) => ({
    status: 200,
    body: { ...detail.session, ...seen }
  }))

  const replies = await Promise.all([client.attention(raw), client.attention(raw)])
  assert.deepEqual(replies, [{ route, ok: true, key: ticket }, rejected])
  assert.deepEqual(await client.attention(raw), rejected)
})

test("marking the main chat unread preserves the seen sequence and sends an empty object", async (t) => {
  const { client, row, expectPost } = await fixture(t, { main: seen })
  const ticket = ticketFor(row.home, sessionId, false)
  expectPost(sessionId + "/unread", {}, ({ detail }) => ({
    status: 200,
    body: { ...detail.session, ...manual }
  }))
  assert.deepEqual(await client.attention(request(ticket, "unread")), {
    route,
    ok: true,
    key: ticket
  })
})

for (const { action, before, after, body } of [
  { action: "read", before: sideManual, after: sideSeen, body: { throughSequence: 3 } },
  { action: "unread", before: sideSeen, after: sideManual, body: {} }
]) {
  test(
    "marking a side chat " + action + " targets only that chat while home is open",
    async (t) => {
      const { client, row, expectPost } = await fixture(t, { side: before })
      const ticket = ticketFor(row.tabs[0], sideId, action === "read")
      assert.notEqual(ticket, ticketFor(row.home, sessionId, true))
      assert.equal((await client.open(sessionId)).ok, true)
      expectPost(sideId + "/" + action, body, ({ navigation }) => ({
        status: 200,
        body: { ...navigation.sessions[1], ...after }
      }))
      assert.deepEqual(await client.attention(request(ticket, action)), {
        route,
        ok: true,
        key: ticket
      })
    }
  )
}

test("invalid commands and caller-supplied targets or sequences cannot authorize a write", async (t) => {
  const { client, row } = await fixture(t)
  const ticket = ticketFor(row.home, sessionId, true)
  const command = { ticket, action: "read" }
  for (const raw of [
    "@attention:{",
    "@rename:" + JSON.stringify(command),
    request(sideId, "read"),
    request(ticket, "toggle"),
    "@attention:" + JSON.stringify({ ...command, sessionId: sideId }),
    "@attention:" + JSON.stringify({ ...command, throughSequence: 99 })
  ]) {
    assert.deepEqual(await client.attention(raw), rejected)
  }
})

for (const [reason, change] of Object.entries({
  "new attention": (f) => setSession(f, { latestAttentionSequence: 8, unreadCount: 3 }),
  "a replaced session": (f) => setSession(f, { createdAt: later }),
  "a replaced pane": (f) => (f.navigation.panes[0].createdAt = later),
  "a changed machine": (f) => (f.info.machineId = "replacement")
})) {
  test("a stale ticket cannot write after " + reason, async (t) => {
    const f = await fixture(t)
    const ticket = ticketFor(f.row.home, sessionId, true)
    change(f)
    f.navigation.eventCursor++
    assert.deepEqual(await f.client.attention(request(ticket, "read")), rejected)
  })
}

for (const [reason, response] of Object.entries({
  "HTTP 201": (summary) => ({ status: 201, body: summary }),
  "a wrapped summary": (summary) => ({ status: 200, body: { session: summary } }),
  "another session": (summary) => ({ status: 200, body: { ...summary, id: sideId } }),
  "a replacement": (summary) => ({ status: 200, body: { ...summary, createdAt: later } }),
  "an unread result": (summary) => ({ status: 200, body: { ...summary, ...pending } }),
  "a changed machine": (summary, info) => {
    info.machineId = "replacement"
    return { status: 200, body: summary }
  },
  "a lost response": () => ({ disconnect: true })
})) {
  test("a read rejects " + reason + " and cannot be replayed", async (t) => {
    const { client, row, expectPost } = await fixture(t)
    const raw = request(ticketFor(row.home, sessionId, true), "read")
    expectPost(sessionId + "/read", { throughSequence: 7 }, ({ detail, info }) =>
      response({ ...detail.session, ...seen }, info)
    )
    assert.deepEqual(await client.attention(raw), rejected)
    assert.deepEqual(await client.attention(raw), rejected)
  })
}

test("a successful HTTP status cannot confirm unread with a still-read summary", async (t) => {
  const { client, row, expectPost } = await fixture(t, { main: seen })
  const ticket = ticketFor(row.home, sessionId, false)
  expectPost(sessionId + "/unread", {}, ({ detail }) => ({ status: 200, body: detail.session }))
  assert.deepEqual(await client.attention(request(ticket, "unread")), rejected)
})
