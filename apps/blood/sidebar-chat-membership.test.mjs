import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { later, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { addSide } from "./launch-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sideId = "af8b9497-4e5b-42bc-9b44-00e247d13a2d"
const sidePath = "/v1/sessions/" + sideId
const sidePrompt = "Review the sidebar changes."

test("read-only polling adds a side chat once and tracks unread marks", posixOnly, async (t) => {
  const server = await connect(t, "read-only")
  const { client, navigation } = server
  const original = await client.open(sessionId)
  const side = publishSide(server)
  const page = await openArrival(server)
  assert.equal(page.ticket, undefined)
  assert.equal(client.submit, undefined)

  const repeat = await poll(server)
  assert.equal(repeat.unchanged, true)
  assert.deepEqual(arrivals(repeat), [])

  side.unreadCount = 1
  navigation.eventCursor++
  const next = await poll(server)
  assert.deepEqual(arrivals(next), [])
  assert.deepEqual(
    next.sidebar.map(({ id, tabs }) => ({ id, tabs })),
    [{ id: "workspace", tabs: [{ id: sideId, mark: "unread" }] }]
  )

  const home = await client.open(sessionId)
  assert.equal(home.route, sessionId)
  assert.deepEqual(home.lines, original.lines)
  assert.equal((await client.open(sideId)).lines[0].text, sidePrompt)
  assert.deepEqual(server.writes(), [])
})

test("discovery preserves the home ticket and routes both sends", posixOnly, async (t) => {
  const server = await connect(t, "interactive")
  const { client, routes, prompts } = server
  const home = await client.open(sessionId)
  assert.ok(home.ticket)
  publishSide(server)
  const side = await openArrival(server)
  assert.ok(side.ticket)
  assert.notEqual(side.ticket, home.ticket)
  assert.deepEqual(server.writes(), [])

  const sidePrompts = []
  const post = "POST " + sidePath + "/prompt"
  routes[post] = (body) => {
    sidePrompts.push(body)
    return {
      status: 202,
      body: { accepted: true, sessionId: sideId, queueItemId: body.messageId, delivered: "sent" }
    }
  }

  await send(client, side, "Continue the review.")
  await send(client, home, "Continue the original task.")
  assert.deepEqual(server.writes(), [post, "POST /v1/sessions/" + sessionId + "/prompt"])
  assert.equal(sidePrompts[0].messageId, side.ticket)
  assert.equal(prompts[0].messageId, home.ticket)
})

test("a chat from another project cannot join the active workspace", posixOnly, async (t) => {
  const server = await connect(t, "read-only")
  publishSide(server, "other-project")
  const reply = await poll(server)
  assert.deepEqual(reply.sidebar, [])
  await assert.rejects(server.client.open(sideId), /Unknown workspace tab/)
  assert.equal((await server.client.open(sessionId)).route, sessionId)
  assert.deepEqual(server.writes(), [])
})

test(
  "partial navigation is retried at the same cursor before a side chat appears",
  posixOnly,
  async (t) => {
    const server = await connect(t, "read-only")
    publishSide(server)
    server.navigation.deleted = {}
    assert.deepEqual(arrivals(await poll(server)), [])
    await assert.rejects(server.client.open(sideId), /Unknown workspace tab/)
    delete server.navigation.deleted
    await openArrival(server)
    assert.equal((await poll(server)).unchanged, true)
    assert.deepEqual(server.writes(), [])
  }
)

test(
  "foreign pane owners and ambiguous sessions cannot replace the authorized chat",
  posixOnly,
  async (t) => {
    const server = await connect(t, "read-only")
    const { client, navigation } = server
    const home = await client.open(sessionId)
    const side = publishSide(server)
    const saved = structuredClone(navigation)
    for (const change of [
      (rows) => {
        rows.sessions.push({ ...side, id: side.id.toUpperCase() })
      },
      (rows) => {
        rows.panes[1].id = rows.panes[0].id.toUpperCase()
      },
      (rows) => {
        rows.panes[1].workspaceId = "another"
      },
      (rows) => {
        rows.workspaces[0].createdAt = later
      },
      (rows) => {
        rows.workspaces[0].mainSessionId = side.id
      },
      (rows) => {
        rows.panes[0].createdAt = later
      },
      (rows) => {
        rows.checkouts[0].createdAt = later
      }
    ]) {
      change(navigation)
      navigation.eventCursor++
      assert.deepEqual(arrivals(await poll(server)), [])
      await assert.rejects(client.open(sideId), /Unknown workspace tab/)
      const cursor = navigation.eventCursor
      Object.assign(navigation, structuredClone(saved), { eventCursor: cursor })
    }
    navigation.eventCursor++
    await openArrival(server)
    assert.equal((await client.open(sessionId)).route, home.route)
    assert.deepEqual(server.writes(), [])
  }
)

test(
  "a terminal refresh does not trigger extra snapshots at the same cursor",
  posixOnly,
  async (t) => {
    const server = await connect(t, "read-only")
    const { navigation } = server
    navigation.panes.push({
      id: "terminal",
      workspaceId: "workspace",
      createdAt: later,
      paneType: "terminal",
      providerId: "codevisor",
      terminalActivity: "idle"
    })
    navigation.eventCursor++
    assert.deepEqual(arrivals(await poll(server)), [])
    assert.equal((await poll(server)).unchanged, true)
    assert.deepEqual(server.writes(), [])
  }
)

async function connect(t, mode) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const [workspace] = client.snapshot.workspaces
  assert.equal(workspace.id, "workspace")
  assert.equal(workspace.home.id, sessionId)
  assert.deepEqual(workspace.tabs, [])
  const writes = () => server.requests.filter((request) => !request.startsWith("GET "))
  return { ...server, navigation, client, routes, writes }
}

function publishSide({ navigation, pages, detail }, projectId = navigation.sessions[0].projectId) {
  const { response } = addSide(navigation, {
    ...navigation.sessions[0],
    id: sideId,
    title: "Sidebar review",
    createdAt: later,
    createdBy: "user",
    projectId
  })
  Object.assign(response.pane, { createdAt: later, resourceServerId: "local" })
  response.session.agentSessionId = "side-thread"

  const page = structuredClone(detail)
  page.session = structuredClone(response.session)
  page.eventCursor = navigation.eventCursor
  for (const item of page.items) {
    item.sessionId = sideId
    item.id = "side-" + item.id
    item.createdAt = later
  }
  page.items[0].text = sidePrompt
  mirrorTranscript(page)
  pages.set(sidePath, page)
  pages.set(sidePath + "/queue", [])
  return response.session
}

async function poll({ client, navigation }) {
  const signal = AbortSignal.timeout(10000)
  let reply = await client.open("@sidebar")
  while (reply.waiting) {
    await setImmediate(undefined, { signal })
    reply = await client.open("@sidebar")
  }
  assert.equal(reply.route, "@sidebar")
  assert.equal(reply.ok, true)
  assert.equal(reply.through, navigation.eventCursor)
  return reply
}

function arrivals(reply) {
  return (reply.sidebar ?? []).flatMap((row) => row.added_tabs ?? [])
}

async function openArrival(server) {
  const { sidebar } = await poll(server)
  assert.equal(sidebar.length, 1)
  const [row] = sidebar
  assert.equal(row.id, "workspace")
  assert.equal(row.added_tabs.length, 1)
  const [tab] = row.added_tabs
  assert.partialDeepStrictEqual(tab, { id: sideId, title: "Sidebar review", harness: "codex" })
  assert.equal(tab.kind ?? "chat", "chat")
  if (tab.folder) assert.equal(tab.folder, server.client.snapshot.workspaces[0].home.folder)

  const page = await server.client.open(tab.id)
  assert.equal(page.route, sideId)
  assert.equal(page.lines[0].text, sidePrompt)
  return page
}

async function send(client, page, text) {
  const request = { session: page.route, ticket: page.ticket, text, retry: false }
  assert.equal(await client.submit(request), "accepted")
}
