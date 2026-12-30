import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const review = "@terminal-plan:workspace"
const start = "POST /v1/terminals"
const runtime = {
  terminalId: "runtime",
  nextOutputSeq: 1,
  websocketPath: "/v1/terminals/runtime/socket"
}

async function fixture(t, mode = "interactive", before) {
  const routes = {}
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  before?.(navigation)
  const calls = () => server.requests.filter((request) => !request.startsWith("GET "))
  const writes = []
  routes[start] = (request) => {
    writes.push(request)
    return { status: 201, body: runtime }
  }
  routes["GET /v1/terminals/runtime/screen?format=text"] = () => ({
    status: 200,
    body: { format: "text", screen: "Ready\n" }
  })
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const workspace = client.snapshot.workspaces.find((row) => row.id === "workspace")
  return { ...server, navigation, calls, routes, writes, open: client.open, workspace }
}

async function prepare(t, save) {
  const sample = await fixture(t)
  const { open, routes, navigation } = sample
  const { ticket: id, name } = await open(review)
  assert.equal(name, sample.root)
  assert.match(id, /^[a-f0-9-]{36}$/)
  const put = "PUT /v1/workspaces/workspace/panes/" + id
  const resourceId = sessionId.toUpperCase() + ":" + id.toUpperCase()
  const pane = {
    providerId: "codevisor",
    paneType: "terminal",
    title: "Terminal",
    checkoutId: "checkout",
    resourceKind: "terminal",
    id,
    resourceId
  }
  routes[put] = (body) => {
    assert.deepEqual(body, pane)
    const stored = { ...body, workspaceId: "workspace", createdAt, position: "z", revision: 1 }
    navigation.panes.push(stored)
    navigation.eventCursor++
    const result = { status: 200, body: stored }
    if (save) save(result, navigation)
    return result
  }
  return {
    ...sample,
    id,
    resourceId,
    put,
    create: "@terminal-create:" + id,
    attach: "@terminal:" + id
  }
}

test("new terminal requires one reviewed local session and a persisted Swift-compatible pane before starting the default shell", async (t) => {
  const s = await prepare(t)
  assert.equal(s.workspace.new_terminal, true)
  assert.deepEqual(s.calls(), [])
  const response = await s.open(s.create)
  assert.equal(response.ok, true)
  assert.deepEqual(response.entries, [
    {
      id: "terminal:" + s.id,
      title: "Terminal",
      kind: "terminal",
      detail: "",
      terminal_access: true
    }
  ])
  assert.deepEqual(s.calls(), [s.put, start])
  assert.deepEqual(s.writes, [{ sessionId: s.resourceId, cwd: s.root, cols: 80, rows: 24 }])
  const screen = await s.open(s.attach)
  assert.equal(screen.terminal.text, "Ready\n")
  assert.deepEqual(s.writes[1], { ...s.writes[0], attachOnly: true })
  await assert.rejects(s.open(s.create))
  assert.deepEqual(s.calls(), [s.put, start, start])
})

test("read-only terminals offer no shell creation or pane writes", async (t) => {
  const s = await fixture(t, "read-only")
  assert.equal(s.workspace.new_terminal, undefined)
  await assert.rejects(s.open(review))
  await assert.rejects(s.open("@terminal-create:workspace"))
  assert.deepEqual(s.calls(), [])
})

test("only the most recent review can create a terminal and no client path or command can be supplied", async (t) => {
  const s = await prepare(t)
  const next = await s.open(review)
  assert.notEqual(next.ticket, s.id)
  for (const attempt of [
    s.create,
    "@terminal-create:workspace",
    s.create + ":command",
    review + "?cwd=/tmp",
    "@terminal-plan:foreign"
  ]) {
    await assert.rejects(s.open(attempt))
  }
  assert.deepEqual(s.calls(), [])
})

test("a repeated launch cannot write twice while the first request is in flight", async (t) => {
  const s = await prepare(t)
  const work = s.open(s.create)
  await assert.rejects(s.open(s.create))
  assert.equal((await work).ok, true)
  assert.deepEqual(s.calls(), [s.put, start])
})

for (const [reason, change] of [
  ["workspace archived", (s) => (s.navigation.workspaces[0].isArchived = true)],
  ["folder retargeted", (s) => (s.navigation.workspaces[0].rootDirectory = "/other")],
  ["checkout replaced", (s) => (s.navigation.checkouts[0].createdAt = "2026-03-01T00:00:00.000Z")],
  ["foreign server", (s) => (s.navigation.sessions[0].serverId = "other")],
  ["session moved", (s) => (s.navigation.sessions[0].workspaceId = "other")],
  ["sandbox attached", (s) => (s.navigation.sessions[0].labels = { "codevisor-sandbox": "test" })],
  ["navigation rollback", (s) => s.navigation.eventCursor--],
  ["pane collision", (s) => s.navigation.panes.push({ id: s.id.toUpperCase() })],
  [
    "resource collision",
    (s) => s.navigation.panes.push({ id: "other", resourceId: s.resourceId.toLowerCase() })
  ]
]) {
  test("new terminal never starts after " + reason, async (t) => {
    const s = await prepare(t)
    change(s)
    await assert.rejects(s.open(s.create))
    assert.deepEqual(s.calls(), [])
  })
}

for (const [reason, change] of [
  ["unknown save", (result) => (result.disconnect = true)],
  ["missing pane", (_result, nav) => nav.panes.pop()],
  ["workspace archived", (_result, nav) => (nav.workspaces[0].isArchived = true)],
  ["resource changed", (result) => (result.body.resourceId = "other")],
  ["attach-only pane", (result) => (result.body.metadata = JSON.stringify({ attachOnly: true }))],
  ["different checkout", (_result, nav) => (nav.panes.at(-1).checkoutId = "other")]
]) {
  test("new terminal stops before shell startup after " + reason, async (t) => {
    const s = await prepare(t, change)
    await assert.rejects(s.open(s.create))
    await assert.rejects(s.open(s.create))
    assert.deepEqual(s.calls(), [s.put])
  })
}

test("lost terminal receipt preserves only a route to attach to the existing session", async (t) => {
  const s = await prepare(t)
  s.routes[start] = (body) => {
    s.writes.push(body)
    if (!body.attachOnly) return { disconnect: true }
    return { status: 201, body: runtime }
  }
  const result = await s.open(s.create)
  assert.equal(result.reason, "unconfirmed")
  assert.equal(result.entries[0].id, "terminal:" + s.id)
  await assert.rejects(s.open(s.create))
  assert.equal((await s.open(s.attach)).ok, true)
  assert.deepEqual(
    s.writes.map((row) => row.attachOnly),
    [undefined, true]
  )
})
