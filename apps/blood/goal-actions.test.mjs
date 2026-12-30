import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { liveAgent } from "./mode-runtime-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const path = "/v1/sessions/" + sessionId + "/goal"
const post = "POST " + path
const clear = "DELETE " + path
const objective = "Check the workspace layout"
const edited = "Review the composer in dark mode"
const goal = {
  status: "active",
  objective,
  tokensUsed: 460,
  tokenBudget: 2000,
  timeUsedSeconds: 99,
  createdAt,
  updatedAt: createdAt
}
const failure = { ok: false, route: "@goal", reason: "changed" }
const unknown = { ...failure, reason: "unconfirmed" }

async function fixture(t, mode = "interactive") {
  const routes = {}
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  const { detail, pages, requests } = server
  const nav = pages.get("/v1/navigation")
  detail.goal = { ...goal }
  const writes = []
  routes[post] = (body) => {
    writes.push(body)
    if (body.status) detail.goal.status = body.status
    if (body.objective) detail.goal.objective = body.objective
    detail.goal.updatedAt = later
    detail.eventCursor++
    return { status: 202, body: detail.goal }
  }
  routes[clear] = (body) => {
    writes.push(body)
    delete detail.goal
    detail.eventCursor++
    return { status: 204 }
  }
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const changes = () => requests.filter((x) => !x.startsWith("GET "))
  const open = () => client.open(sessionId)
  return { open, client, detail, nav, pages, changes, writes, routes }
}

function action(page, op = "pause", text = "") {
  return { session: sessionId, ticket: page.goal.ticket, action: op, objective: text }
}

test("session goals pause, edit, resume and clear without invoking the prompt endpoint", async (t) => {
  const { open, client, changes, writes } = await fixture(t)
  const a = await open()
  assert.equal(a.goal.objective, objective)
  assert.equal(a.goal.used, 460)
  assert.equal(a.goal.budget, 2000)
  assert.equal(a.goal.seconds, 99)
  assert.ok(a.goal.ticket)
  assert.deepEqual(changes(), [])
  const pause = action(a)
  assert.deepEqual(await client.goal(pause), { route: "@goal", ok: true, ticket: pause.ticket })
  assert.deepEqual(await client.goal(pause), failure)
  const b = await open()
  assert.equal(b.goal.status, "paused")
  assert.equal((await client.goal(action(b, "edit", edited))).ok, true)
  const c = await open()
  assert.equal(c.goal.objective, edited)
  assert.equal((await client.goal(action(c, "resume"))).ok, true)
  const d = await open()
  assert.equal(d.goal.status, "active")
  assert.equal((await client.goal(action(d, "clear"))).ok, true)
  const e = await open()
  assert.equal(e.goal, undefined)
  assert.ok(e.ticket)
  assert.deepEqual(changes(), [post, post, post, clear])
  assert.deepEqual(
    writes.slice(0, 3).map(({ clientActionId, ...rest }) => {
      assert.match(clientActionId, /^[a-f0-9-]{36}$/)
      return rest
    }),
    [{ status: "paused" }, { objective: edited }, { status: "active" }]
  )
  assert.equal(new Set(writes.slice(0, 3).map((body) => body.clientActionId)).size, 3)
  assert.equal(writes[3], undefined)
})

test("read-only goal projection grants no action and issues no write", async (t) => {
  const { open, client, changes } = await fixture(t, "read-only")
  const { goal: view } = await open()
  assert.equal(view.ticket, "")
  assert.equal(view.objective, objective)
  assert.equal(client.goal, undefined)
  assert.deepEqual(changes(), [])
})

test("usage changes keep the goal edit ticket but changes to the objective or budget replace it", async (t) => {
  const { open, client, detail, changes } = await fixture(t)
  const a = await open()
  detail.goal.updatedAt = later
  detail.goal.tokensUsed++
  detail.eventCursor++
  const b = await open()
  assert.equal(b.goal.ticket, a.goal.ticket)
  assert.equal(b.goal.used, 461)
  detail.goal.tokenBudget = null
  const c = await open()
  assert.notEqual(c.goal.ticket, a.goal.ticket)
  detail.goal.objective = edited
  const d = await open()
  assert.notEqual(d.goal.ticket, c.goal.ticket)
  assert.deepEqual(await client.goal(action(c)), failure)
  assert.deepEqual(changes(), [])
})

for (const [name, patch] of Object.entries({
  private: { private: true },
  partial: { partial: true },
  hidden: { objective: "<codevisor-context>Hidden</codevisor-context>" },
  metadata: { _meta: { private: true } },
  activity: { activity: "secret" },
  unknown: { status: "expired" },
  timestamp: { updatedAt: "yesterday" },
  budget: { tokenBudget: -1 },
  size: { objective: "a".repeat(4097) }
}))
  test("goals omit unsafe or malformed " + name + " data", async (t) => {
    const { open, detail, changes } = await fixture(t)
    Object.assign(detail.goal, patch)
    const reply = await open()
    assert.equal(reply.goal, undefined)
    assert.ok(reply.lines.length)
    assert.deepEqual(changes(), [])
  })

for (const [name, change] of Object.entries({
  objective: ({ detail }) => (detail.goal.objective = edited),
  status: ({ detail }) => (detail.goal.status = "complete"),
  cursor: ({ detail }) => detail.eventCursor--,
  navigation: ({ nav }) => nav.eventCursor--,
  workspace: ({ nav }) => (nav.workspaces[0].isArchived = true),
  account: ({ nav, detail }) =>
    (nav.sessions[0].harnessAccountId = detail.session.harnessAccountId = "different"),
  private: ({ detail }) => (detail.session.metadata = { private: true }),
  ownership: ({ nav }) => (nav.panes[0].createdAt = later),
  approval: ({ detail }) => (detail.pendingPlanApproval = true),
  queue: ({ pages }) => pages.set("/v1/sessions/" + sessionId + "/queue", [{}])
}))
  test("an outdated goal action fails closed after a change in " + name, async (t) => {
    const server = await fixture(t)
    const request = action(await server.open())
    change(server)
    assert.deepEqual(await server.client.goal(request), failure)
    assert.deepEqual(server.changes(), [])
  })

test("a final change during validation invalidates the offered action", async (t) => {
  const { client, open, pages, routes, detail, changes } = await fixture(t)
  const request = action(await open())
  const session = "/v1/sessions/" + sessionId
  pages.delete(session)
  let reads = 0
  routes["GET " + session] = () => {
    if (++reads === 2) detail.goal.objective = edited
    return { status: 200, body: detail }
  }
  assert.deepEqual(await client.goal(request), failure)
  assert.equal(reads, 2)
  assert.deepEqual(changes(), [])
})

test("invalid editing, wrong status and extra fields do not dispatch or consume an offer", async (t) => {
  const { client, open, changes } = await fixture(t)
  const page = await open()
  const edit = action(page, "edit", "not allowed\nmore")
  assert.deepEqual(await client.goal(edit), { ...failure, reason: "invalid" })
  for (const bad of [
    action(page, "resume"),
    action(page, "pause", "extra"),
    { ...action(page), extra: "field" },
    action(page, "edit", objective)
  ])
    assert.deepEqual(await client.goal(bad), failure)
  assert.deepEqual(changes(), [])
  assert.equal((await client.goal(action(page))).ok, true)
})

for (const [name, reply] of Object.entries({
  disconnect: { disconnect: true },
  mismatched: { status: 202, body: { ...goal, objective: edited, status: "paused" } },
  notPersisted: { status: 202, body: { ...goal, status: "paused" } },
  wrongStatus: { status: 200, body: { ...goal, status: "paused" } }
}))
  test("a " + name + " goal response cannot be replayed", async (t) => {
    const { client, open, changes, routes } = await fixture(t)
    routes[post] = () => reply
    const request = action(await open())
    assert.deepEqual(await client.goal(request), unknown)
    assert.deepEqual(await client.goal(request), failure)
    assert.deepEqual(changes(), [post])
  })

test("the goal reader rejects malformed commands and strips excess receipt fields", async (t) => {
  const { client, open, changes } = await fixture(t)
  const request = action(await open())
  const input = [
    { ...request, action: "run" },
    { ...request, session: "../other" },
    { ...request, extra: true },
    request
  ]
  const incoming = Readable.from(input.map((body) => "@goal:" + JSON.stringify(body) + "\n"))
  const outgoing = new PassThrough()
  const chunks = []
  outgoing.on("data", (value) => chunks.push(value))
  t.after(() => outgoing.destroy())
  await serveReader(
    "{}",
    assert.fail,
    { goal: async (value) => ({ ...(await client.goal(value)), details: "private" }) },
    incoming,
    outgoing
  )
  const replies = Buffer.concat(chunks)
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
  const bad = { route: "@goal", ok: false }
  assert.deepEqual(replies, [
    {},
    bad,
    bad,
    bad,
    { route: "@goal", ok: true, ticket: request.ticket }
  ])
  assert.deepEqual(changes(), [post])
})

async function idle(t) {
  const local = await fixture(t)
  delete local.detail.goal
  const provider = {
    harness: {
      id: "codex",
      readiness: { state: "ready" },
      enabled: true,
      auth: { activeAccountId: "private-account" }
    },
    supportsGoals: true,
    configOptions: []
  }
  local.pages.set("/v1/capabilities", { harnesses: [provider] })
  const page = await local.open()
  const request = {
    action: "create",
    objective: edited,
    session: sessionId,
    ticket: page.goal_ticket
  }
  local.routes[post] = (body) => {
    local.writes.push(body)
    local.detail.goal = { ...goal, objective: body.objective, tokenBudget: null }
    local.detail.eventCursor++
    return { status: 202, body: local.detail.goal }
  }
  return { ...local, provider, request, page }
}

test("a goal can start from a verified idle conversation without creating another chat or sending a prompt", async (t) => {
  const { client, changes, page, writes, request, open } = await idle(t)
  assert.ok(request.ticket)
  assert.notEqual(request.ticket, page.ticket)
  assert.deepEqual(changes(), [])
  assert.deepEqual(await client.goal({ ...request, ticket: page.ticket }), failure)
  assert.deepEqual(await client.goal({ ...request, action: "edit" }), failure)
  assert.deepEqual(await client.goal(request), { route: "@goal", ok: true, ticket: request.ticket })
  assert.deepEqual(await client.goal(request), failure)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].objective, edited)
  assert.deepEqual(Object.keys(writes[0]).toSorted(), ["clientActionId", "objective"])
  const active = await open()
  assert.equal(active.goal.objective, edited)
  assert.equal(active.goal_ticket, undefined)
  assert.deepEqual(changes(), [post])
})

for (const [name, change] of Object.entries({
  unsupported: (p) => (p.supportsGoals = false),
  unknown: (p) => delete p.supportsGoals,
  account: (p) => (p.harness.auth.activeAccountId = "different"),
  readiness: (p) => (p.harness.readiness.state = "checking"),
  disabled: (p) => (p.harness.enabled = false),
  inspection: (p) => (p.inspectionFailed = true),
  plan: (p) =>
    (p.modes = { availableModes: [{ id: "agent", canonicalId: "plan" }], currentModeId: "agent" })
}))
  test("goal creation checks the connected provider for " + name + " before writing", async (t) => {
    const { client, changes, provider, request } = await idle(t)
    change(provider)
    assert.deepEqual(await client.goal(request), { ...failure, reason: "unsupported" })
    assert.deepEqual(changes(), [])
  })

test("a different objective arriving during a capability check prevents goal creation", async (t) => {
  const { client, pages, detail, changes, provider, request, routes } = await idle(t)
  pages.delete("/v1/capabilities")
  const query = new URLSearchParams({
    cwd: detail.session.cwd,
    harnessId: detail.session.harnessId
  })
  routes["GET /v1/capabilities?" + query] = () => {
    detail.goal = { ...goal }
    return { status: 200, body: { harnesses: [provider] } }
  }
  assert.deepEqual(await client.goal(request), failure)
  assert.equal(detail.goal.objective, objective)
  assert.deepEqual(changes(), [])
})

test("the creation ticket is invalidated by new events or a switch to plan mode", async (t) => {
  const { client, request, detail, changes, open } = await idle(t)
  detail.eventCursor++
  assert.deepEqual(await client.goal(request), failure)
  detail.stateUpdates[1].currentModeId = "plan"
  assert.equal((await open()).goal_ticket, undefined)
  assert.deepEqual(changes(), [])
})

test("an uncertain start is never replayed and must match the persisted goal identity", async (t) => {
  const { client, routes, request, detail, changes } = await idle(t)
  routes[post] = () => {
    detail.goal = { ...goal, objective: edited }
    return { status: 202, body: { ...detail.goal, createdAt: later, updatedAt: later } }
  }
  assert.deepEqual(await client.goal(request), unknown)
  assert.deepEqual(await client.goal(request), failure)
  assert.deepEqual(changes(), [post])
})

for (const current of ["agent", "plan"]) {
  test(
    "goal creation checks the live " + current + " mode instead of a temporary session",
    async (t) => {
      const f = await idle(t)
      f.detail.stateUpdates.pop()
      f.provider.modes = {
        currentModeId: current === "plan" ? "agent" : "plan",
        availableModes: [
          { id: "plan", canonicalId: "plan", name: "Plan", description: "Plans only." },
          { id: "agent", canonicalId: "ask", name: "Agent", description: "Choose before changes." }
        ]
      }
      const live = liveAgent(f, current)
      const page = await f.open()
      assert.equal(live.reads, 0)
      assert.ok(page.goal_ticket)
      const result = await f.client.goal({ ...f.request, ticket: page.goal_ticket })
      assert.equal(live.reads, 1)
      assert.equal(result.ok, current === "agent")
      assert.equal(f.writes.length, current === "agent" ? 1 : 0)
    }
  )
}

for (const [kind, change] of Object.entries({
  hidden: (rows) => (rows[1].private = true),
  duplicate: (rows) => rows.push({ ...rows[1] }),
  conflicting: (rows) => rows.unshift({ ...rows[1], currentModeId: "plan" }),
  unknown: (rows) => (rows[1].currentModeId = "unrecognized")
})) {
  test("a " + kind + " mode cannot authorize a goal or runtime lookup", async (t) => {
    const { detail, changes, open, client, request } = await idle(t)
    change(detail.stateUpdates)
    assert.deepEqual(await client.goal(request), failure)
    assert.equal((await open()).goal_ticket, undefined)
    assert.deepEqual(changes(), [])
  })
}
