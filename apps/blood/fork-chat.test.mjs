import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { endpoint, forkId, forkServer } from "./fork-fixture.mjs"
import { managedClient } from "./worktree.mjs"

async function open(t, { access = "interactive", change, prepare } = {}) {
  const server = await forkServer(t, change)
  prepare?.(server)
  const client = await managedClient(server.home, access)
  t.after(() => client.close())
  const page = await client.open(sessionId)
  const request = { session: sessionId, ticket: page.fork_ticket }
  const apply = () => client.fork(request)
  return { ...server, client, page, request, apply }
}

test("an explicit fork opens a distinct verified workspace, copies history, and accepts a new prompt", async (t) => {
  const f = await open(t)
  assert.ok(f.request.ticket && f.request.ticket !== f.page.ticket)
  const reply = await f.apply()
  assert.equal(reply.ok, true)
  assert.equal(reply.ticket, f.request.ticket)
  assert.equal(reply.workspace.home.id, forkId)
  assert.deepEqual(f.writes, [undefined])
  assert.deepEqual(f.prompts, [])
  assert.ok(!JSON.stringify(reply).includes("private-account"))
  assert.equal((await f.apply()).ok, false)
  const copy = await f.client.open(forkId)
  assert.ok(copy.ticket && copy.ticket !== f.page.ticket)
  assert.deepEqual(
    copy.lines.map((line) => line.text),
    ["private prompt", "private reply", "Chat forked"]
  )
  const original = await f.client.open(sessionId)
  assert.equal(original.lines.length, 2)
  assert.ok(original.ticket)
  assert.equal(
    await f.client.submit({
      session: forkId,
      ticket: copy.ticket,
      text: "Try the other approach",
      files: [],
      retry: false
    }),
    "accepted"
  )
  assert.deepEqual(
    f.requests.filter((req) => !req.startsWith("GET ")),
    [endpoint, "POST /v1/sessions/" + forkId + "/prompt"]
  )
})

test("a browsing window or missing capability has no fork action", async (t) => {
  const view = await open(t, { access: "read-only" })
  assert.equal(view.page.fork_ticket, undefined)
  assert.equal(view.client.fork, undefined)
  for (const patch of [
    { commands: [] },
    { commands: ["/fork"] },
    { hidden: true },
    { commands: ["fork", null] }
  ]) {
    const f = await open(t, { prepare: ({ detail }) => Object.assign(detail.skills, patch) })
    assert.equal(f.page.fork_ticket, undefined)
    assert.equal((await f.apply()).ok, false)
    assert.deepEqual(f.writes, [])
  }
})

for (const [field, mutate] of [
  ["source chat", (f) => (f.navigation.workspaces[0].mainSessionId = "other")],
  ["account", (f) => setSession(f, { harnessAccountId: "different" })],
  ["agent", (f) => setSession(f, { agentSessionId: "changed" })],
  ["capability", (f) => (f.detail.skills.commands = [])],
  ["turn", (f) => f.detail.items.at(-1).revision++],
  ["session cursor", (f) => f.detail.eventCursor++],
  ["navigation cursor", (f) => f.navigation.eventCursor--],
  ["private session", (f) => (f.detail.session.metadata = { hidden: true })],
  ["running session", (f) => setSession(f, { sidebarState: "inProgress" })],
  ["queue", (f) => f.pages.get("/v1/sessions/" + sessionId + "/queue").push({ id: "later" })]
]) {
  test("fork rejects a changed " + field + " before posting", async (t) => {
    const f = await open(t)
    mutate(f)
    assert.equal((await f.apply()).reason, "changed")
    assert.deepEqual(f.writes, [])
  })
}

for (const [field, mutate] of [
  ["lost receipt", (f) => (f.result.disconnect = true)],
  ["incorrect status", (f) => (f.result.status = 200)],
  ["source reuse", (f) => (f.result.body.id = sessionId)],
  ["old workspace", (f) => (f.result.body.workspaceId = "workspace")],
  ["other source", (f) => (f.result.body.forkedFromAgentId = "other")],
  ["other machine", (f) => (f.result.body.forkedFromAgentMachineId = "remote")],
  ["account drift", (f) => (f.session.harnessAccountId = "other")],
  ["agent reuse", (f) => (f.copy.session.agentSessionId = "native-thread")],
  ["checkout drift", (f) => (f.session.checkoutId = "other")],
  ["pane drift", (f) => (f.pane.resourceId = "other")],
  ["missing marker", (f) => f.copy.items.pop()],
  ["stale copy", (f) => f.copy.items.at(-1).sequence--]
]) {
  test("fork cannot open or replay after " + field, async (t) => {
    const f = await open(t, { change: mutate })
    const reply = await f.apply()
    assert.equal(reply.reason, "unconfirmed")
    assert.equal(reply.workspace, undefined)
    assert.equal((await f.apply()).ok, false)
    assert.deepEqual(f.writes, [undefined])
    assert.deepEqual(f.prompts, [])
  })
}

test("fork requires its own single-use ticket and sends no extra fields", async (t) => {
  const f = await open(t)
  assert.equal((await f.client.fork({ ...f.request, ticket: f.page.ticket })).ok, false)
  assert.equal((await f.client.fork({ ...f.request, extra: "value" })).ok, false)
  assert.deepEqual(f.writes, [])
  const results = await Promise.all([f.apply(), f.apply()])
  assert.deepEqual(
    results.map((x) => x.ok),
    [true, false]
  )
  assert.deepEqual(f.writes, [undefined])
})
