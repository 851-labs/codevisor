import assert from "node:assert/strict"
import { test } from "node:test"

import { fernAgents, childId, nestedId } from "./bot-agent-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const request = (chat, scope, key = "", text = "") =>
  "@draft:" + JSON.stringify({ chat, scope, key, text })

async function sample(t, mode = "interactive") {
  const fixture = await fernAgents(t)
  const { home, root, requests } = fixture
  const client = await (process.platform === "win32"
    ? worktree(root, { live: mode === "interactive" })
    : managedClient(home, mode))
  t.after(() => client.close())
  const list = await client.open("@bots")
  const page = await client.open("bot:fern")
  const writes = () => requests.filter((r) => !r.startsWith("GET "))
  const send = (reply) =>
    client.submit({
      session: reply.route,
      ticket: reply.ticket,
      text: "Check spacing too.",
      files: [],
      retry: false
    })
  return { ...fixture, list, page, client, writes, send }
}

test("opening a bot's agent verifies ancestry, follows a nested agent and reopens its parent", async (t) => {
  const s = await sample(t)
  assert.deepEqual(s.page.bot_agents, {
    owner: "fern",
    children: [
      {
        id: childId,
        title: "Sidebar review",
        kind: "agent",
        status: "",
        available: true,
        harness: "codex"
      }
    ]
  })
  const page = await s.client.open(childId)
  assert.equal(page.route, childId)
  assert.equal(page.bot_agents.active.id, childId)
  assert.equal(page.bot_agents.children[0].id, nestedId)
  assert.equal(page.bot_agents.parent, undefined)
  assert.match(page.lines.at(-1).text, /labels line up/)
  const nested = await s.client.open(nestedId)
  assert.equal(nested.bot_agents.parent.id, childId)
  assert.match(nested.lines.at(-1).text, /contrast target/)
  assert.equal((await s.client.open(childId)).route, childId)
  assert.equal((await s.client.open("bot:fern")).bot_scope, s.page.bot_scope)
  assert.deepEqual(s.writes(), [])
})

test("a child without a workspace pane can receive a verified follow-up on its own session", async (t) => {
  const s = await sample(t)
  const page = await s.client.open(childId)
  assert.ok(page.ticket)
  assert.equal(await s.send(page), "accepted")
  const next = await s.client.open(childId)
  assert.ok(next.ticket)
  assert.notEqual(page.ticket, next.ticket)
  assert.equal(next.lines.at(-2).text, "Check spacing too.")
  assert.equal(await s.send(page), "blocked")
  assert.deepEqual(s.writes(), ["POST " + s.child.base + "/prompt"])
})

test("read-only browsing offers no edits, cross-tree or direct child access", async (t) => {
  const s = await sample(t, "read-only")
  await assert.rejects(s.client.open(nestedId))
  const page = await s.client.open(childId)
  assert.equal(page.ticket, undefined)
  assert.equal(page.stop_ticket, undefined)
  assert.equal(page.bot_agents.active.title, "Sidebar review")
  await s.client.open("@bots")
  await assert.rejects(s.client.open(childId))
  assert.deepEqual(s.writes(), [])
})

for (const [name, change] of Object.entries({
  detached: (s) => (s.child.summary.isDetached = true),
  reassigned: (s) => (s.child.summary.createdByAgentId = nestedId),
  changedDetail: (s) => (s.child.session.createdByAgentId = nestedId),
  changedOwner: (s) => (s.bot.createdAt = "2025-04-20T12:00:00Z"),
  checkoutMoved: (s) =>
    (s.navigation.checkouts.find((row) => row.id === "fern-directory").path += "-moved"),
  restored: (s) => (s.child.summary.createdAt = "2024-02-27T10:03:00Z"),
  archived: (s) => (s.bot.isArchived = true),
  hidden: (s) => (s.child.summary.metadata = { visibility: "private" }),
  changedAncestor: (s) => (s.fixture.session.isDetached = true),
  parentReplaced: (s) => s.navigation.sessions.push({ ...s.fixture.session })
})) {
  test("rejects a stale agent offer before writing when " + name, async (t) => {
    const s = await sample(t)
    const page = await s.client.open(childId)
    assert.ok(page.ticket)
    change(s)
    assert.equal(await s.send(page), "blocked")
    assert.deepEqual(s.writes(), [])
    await assert.rejects(s.client.open(childId))
  })
}

test("a superseded view or a changed roster at the final preflight cannot send on a child ticket", async (t) => {
  const s = await sample(t)
  const initial = await s.client.open(childId)
  await s.client.open("bot:fern")
  assert.equal(await s.send(initial), "blocked")
  const fresh = await s.client.open(childId)
  assert.ok(fresh.ticket)
  s.pages.delete("/v1/bots")
  let reads = 0
  s.fixture.routes["GET /v1/bots"] = () => ({ status: 200, body: ++reads === 1 ? [s.bot] : [] })
  assert.equal(await s.send(fresh), "blocked")
  assert.equal(reads, 2)
  assert.deepEqual(s.writes(), [])
})

test("a title edit preserves a verified nested selection but a replaced ancestor retires it", async (t) => {
  const s = await sample(t)
  await s.client.open(childId)
  const nested = await s.client.open(nestedId)
  assert.ok(nested.bot_agents.scope)
  s.nested.session.title = s.nested.summary.title = "Review contrast"
  const home = await s.client.open("bot:fern")
  assert.equal(home.bot_agents.resume.title, "Review contrast")
  const restored = await s.client.open(home.bot_agents.resume.id)
  assert.equal(restored.bot_agents.scope, nested.bot_agents.scope)
  s.child.session.createdAt = s.child.summary.createdAt = "2026-10-01T08:00:00.000Z"
  assert.equal((await s.client.open("bot:fern")).bot_agents.resume, undefined)
  await assert.rejects(s.client.open(nestedId))
})

test("child drafts survive reopening without crossing bot, agent or generation boundaries", async (t) => {
  const s = await sample(t)
  const page = await s.client.open(childId)
  const nested = await s.client.open(nestedId)
  if (process.platform === "win32") {
    assert.equal(s.client.draft, undefined)
    return
  }
  const scope = page.bot_agents.scope
  assert.notEqual(scope, nested.bot_agents.scope)
  const draft = await s.client.draft(request(childId, scope))
  assert.equal(draft.draft_text, "")
  assert.equal(
    (await s.client.draft(request(childId, nested.bot_agents.scope, draft.key, "forged"))).ok,
    false
  )
  assert.equal((await s.client.draft(request(nestedId, scope))).ok, false)
  assert.equal(
    (await s.client.draft(request(childId, scope, draft.key, "Check spacing."))).ok,
    true
  )
  const next = await managedClient(s.home, "interactive")
  t.after(() => next.close())
  await next.open("@bots")
  await next.open("bot:fern")
  const child = await next.open(childId)
  assert.notEqual(child.bot_agents.scope, scope)
  assert.equal((await next.draft(request(childId, scope))).ok, false)
  const saved = await next.draft(request(childId, child.bot_agents.scope))
  assert.equal(saved.draft_text, "Check spacing.")
  const other = await next.open(nestedId)
  assert.equal((await next.draft(request(nestedId, other.bot_agents.scope))).draft_text, "")
  assert.deepEqual(s.writes(), [])
})

test("an agent inspector binds its details to the visible child without reusing a bot gallery", async (t) => {
  const s = await sample(t, "read-only")
  const key = ":bot:fern:" + childId
  const info = "info" + key
  assert.ok(openRoute(info))
  assert.equal(openRoute(info + ":extra"), false)
  await assert.rejects(s.client.open(info))
  await s.client.open(childId)
  const page = await s.client.open(info)
  assert.equal(page.route, info)
  assert.equal(page.details.project, "Fern")
  assert.equal(page.details.transcript, undefined)
  await assert.rejects(s.client.open("info:bot:other:" + childId))
  const seen = s.requests.length
  for (const prefix of ["media", "links"]) {
    const route = prefix + key
    assert.ok(openRoute(route))
    assert.deepEqual((await s.client.open(route)).entries, [])
  }
  assert.equal(
    s.requests.slice(seen).some((r) => /\/workspaces\/.*\/(media|links)/.test(r)),
    false
  )
  await s.client.open(nestedId)
  await assert.rejects(s.client.open(info))
  s.fixture.session.isDetached = true
  await assert.rejects(s.client.open("info:bot:fern:" + nestedId))
  assert.deepEqual(s.writes(), [])
})

test("a lost agent receipt can be retried once after returning from a different room", async (t) => {
  const s = await sample(t)
  const page = await s.client.open(childId)
  const calls = []
  const path = "POST " + s.child.base + "/prompt"
  const submit = s.fixture.routes[path]
  s.fixture.routes[path] = (body) => {
    calls.push(body)
    if (calls.length === 1) return { status: 202, body: {} }
    return submit(body)
  }
  const retry = () =>
    s.client.submit({
      session: childId,
      ticket: page.ticket,
      text: "Check spacing too.",
      files: [],
      retry: true
    })
  assert.equal(await s.send(page), "unknown")
  await s.client.open(nestedId)
  assert.notEqual(await retry(), "accepted")
  assert.equal(calls.length, 1)
  const restored = await s.client.open(childId)
  assert.equal(restored.bot_agents.scope, page.bot_agents.scope)
  assert.equal(await retry(), "accepted")
  assert.equal(await retry(), "accepted")
  assert.equal(calls.length, 2)
  assert.ok(calls[0].clientActionId)
  assert.deepEqual(calls[0], calls[1])
  assert.equal(s.sent.length, 1)
  const fresh = await s.client.open(childId)
  assert.equal(fresh.lines.filter((line) => line.text === "Check spacing too.").length, 1)
  assert.ok(fresh.ticket)
})

test("a replaced parent cannot accept an old child receipt on reentry", async (t) => {
  const s = await sample(t)
  await assert.rejects(s.client.open(nestedId))
  await s.client.open(childId)
  const before = await s.client.open(nestedId)
  const path = "POST " + s.nested.base + "/prompt"
  s.fixture.routes[path] = () => ({ status: 202, body: {} })
  assert.equal(await s.send(before), "unknown")
  s.child.session.createdAt = s.child.summary.createdAt = "2026-10-01T08:00:00.000Z"
  await s.client.open("bot:fern")
  await s.client.open(childId)
  const now = await s.client.open(nestedId)
  assert.notEqual(now.bot_agents.scope, before.bot_agents.scope)
  const status = await s.client.submit({
    session: nestedId,
    ticket: before.ticket,
    text: "Check spacing too.",
    files: [],
    retry: true
  })
  assert.notEqual(status, "accepted")
  assert.deepEqual(s.writes(), [path])
})

function moveFamily(s) {
  const { createdAt, serverId } = s.bot
  const shared = { createdAt, serverId, projectId: "pine-project", workspaceId: "pine-home" }
  const session = { ...shared, id: "pine-session", sidebarState: "idle" }
  const bot = { ...shared, id: "pine", sessionId: session.id, name: "Pine", isArchived: false }
  s.navigation.projects.push({ id: shared.projectId, createdAt, isBot: true, name: "Pine" })
  s.navigation.workspaces.push({
    ...shared,
    id: shared.workspaceId,
    mainSessionId: session.id,
    isArchived: false
  })
  s.navigation.sessions.push(session)
  s.pages.get("/v1/bots").push(bot)
  const prefix = "/v1/sessions/" + session.id
  s.pages.set(prefix + "/conversation", { messages: [], working: false, hasMore: false })
  s.pages.set(prefix + "/transcript", { items: [], eventCursor: 10 })
  s.child.summary.createdByAgentId = session.id
  s.child.session.createdByAgentId = session.id
  s.navigation.eventCursor++
}

test("moving a bot's agents to a fork retains their drafts but retires old permissions", async (t) => {
  const s = await sample(t)
  const initial = await s.client.open(childId)
  assert.ok(initial.ticket)
  const previous = initial.bot_agents.scope
  if (s.client.draft) {
    const key = (await s.client.draft(request(childId, previous))).key
    assert.equal(
      (await s.client.draft(request(childId, previous, key, "Follow up on contrast."))).ok,
      true
    )
  }
  moveFamily(s)
  assert.equal(await s.send(initial), "blocked")
  await s.client.open("@bots")
  const old = await s.client.open("bot:fern")
  assert.equal(old.bot_agents, undefined)
  const next = await s.client.open("bot:pine")
  assert.equal(next.bot_agents.children[0].id, childId)
  const moved = await s.client.open(childId)
  assert.notEqual(previous, moved.bot_agents.scope)
  assert.equal(moved.bot_agents.owner, "pine")
  if (s.client.draft) {
    assert.equal(
      (await s.client.draft(request(childId, moved.bot_agents.scope))).draft_text,
      "Follow up on contrast."
    )
    assert.equal((await s.client.draft(request(childId, previous))).ok, false)
  }
  assert.equal(await s.send(initial), "blocked")
  const nested = await s.client.open(nestedId)
  assert.equal(nested.bot_agents.parent.id, childId)
  const reopened = await s.client.open(childId)
  assert.ok(reopened.ticket)
  assert.deepEqual(s.writes(), [])
  assert.equal(await s.send(reopened), "accepted")
  assert.equal(s.sent.length, 1)
})

test("a moved agent cannot keep using a missing or replaced bot project", async (t) => {
  const s = await sample(t)
  moveFamily(s)
  await s.client.open("@bots")
  await s.client.open("bot:pine")
  const moved = await s.client.open(childId)
  s.pages.get("/v1/bots").shift()
  assert.equal(await s.send(moved), "blocked")
  await assert.rejects(s.client.open(childId))
  assert.deepEqual(s.writes(), [])
})

test("draft continuity ends with the agent session even if the id is reused", async (t) => {
  const s = await sample(t)
  const initial = await s.client.open(childId)
  const scope = initial.bot_agents.scope
  if (s.client.draft) {
    const key = (await s.client.draft(request(childId, scope))).key
    assert.equal((await s.client.draft(request(childId, scope, key, "Keep private."))).ok, true)
  }
  s.child.session.createdAt = s.child.summary.createdAt = "2026-12-14T03:00:00.000Z"
  await s.client.open("bot:fern")
  const newer = await s.client.open(childId)
  assert.notEqual(newer.bot_agents.scope, scope)
  if (s.client.draft)
    assert.equal((await s.client.draft(request(childId, newer.bot_agents.scope))).draft_text, "")
  assert.deepEqual(s.writes(), [])
})
