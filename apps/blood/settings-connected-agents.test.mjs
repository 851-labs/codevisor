import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { agentAccess } from "./settings-connected-agents.mjs"
import { action, failure, line, page, pipe, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const mcpUrl = "https://cloud.codevisor.dev/mcp"
const userId = "personal-user-id"
const clientId = "private-client-id/?a=3"
const connectedAt = "2026-04-03T17:19:01.000Z"
const flags = {
  flags: [
    {
      id: "connectedAgents",
      title: "Connected Agents",
      description: "Manage agents",
      enabled: true
    }
  ]
}
const first = { name: "Study Assistant", clientId, connectedAt }
const another = { name: "Calendar", clientId: "other-client-id" }
const listed = { userId, apps: [first, another], mcpUrl }

function fixture() {
  const state = {
    row: structuredClone(listed),
    enabled: true,
    changes: [],
    reads: 0,
    actor: userId
  }
  async function get(path) {
    assert.equal(path, "feature-flags")
    if (state.enabled === "failed") throw new Error("internal")
    return state.enabled ? flags : { flags: [] }
  }
  async function native(op, fields) {
    assert.equal(fields.userId, userId)
    if (state.actor !== userId) return { ok: false }
    if (op === "connectedAgents") {
      state.reads++
      assert.deepEqual(fields, { userId })
      return structuredClone(state.row)
    }
    assert.equal(op, "disconnectAgent")
    state.changes.push(fields)
    if (!state.unchanged)
      state.row.apps = state.row.apps.filter((app) => app.clientId !== fields.clientId)
    if (state.error) throw new Error(clientId)
    return state.receipt ?? { ok: true, userId }
  }
  const access = () => agentAccess(get, native, userId)
  const open = async () => (await access())(() => "Account").rows[0].actions[0].run()
  return { state, native, access, open }
}

function rows(panel) {
  return panel.groups.flatMap((group) => group.rows)
}

function disconnect(panel, title = first.name) {
  return rows(panel).find((row) => row.title === title).actions[0]
}

test("account entry requires the advertised capability and defers Cloud reads until opened", async () => {
  const { state, access } = fixture()
  for (const value of [false, "failed"]) {
    state.enabled = value
    assert.equal(await access(), undefined)
  }
  state.enabled = true
  const item = (await access())(() => "Account")
  assert.equal(state.reads, 0)
  assert.equal(item.rows[0].actions[0].title, "Manage Agents…")
  state.enabled = false
  const hidden = await item.rows[0].actions[0].run()
  assert.match(hidden.note, /Couldn’t load/)
  assert.equal(hidden.back(), "Account")
  assert.equal(state.reads, 0)
})

test("the URL and app names are public while raw client fields stay in the reader", async () => {
  const { state, open } = fixture()
  state.row.apps[0].uri = "https://unverified.invalid"
  state.row.apps[0].privateField = "unverified value"
  const panel = await open()
  assert.equal(panel.title, "Connected Agents")
  const [url, study, calendar] = rows(panel)
  assert.equal(url.detail, mcpUrl)
  assert.equal(url.copyMcp, true)
  assert.equal(study.title, first.name)
  assert.match(study.detail, /Connected /)
  assert.equal(calendar.detail, "")
  assert.deepEqual(state.changes, [])
  assert.doesNotMatch(JSON.stringify(panel), /client-id|unverified|personal-user/)
  assert.equal(panel.back(), "Account")
})

test("missing optional MCP URL preserves the empty state, refresh and back", async () => {
  const { state, open } = fixture()
  state.row = { userId, apps: [] }
  const empty = await open()
  assert.deepEqual(rows(empty), [{ title: "No agents are connected." }])
  state.row = structuredClone(listed)
  assert.equal(rows(await empty.actions[0].run())[0].detail, mcpUrl)
  assert.equal(empty.back(), "Account")
})

for (const app of [first, another]) {
  test("confirmed removal affects only " + app.name + " and verifies its absence", async () => {
    const { state, open } = fixture()
    const button = disconnect(await open(), app.name)
    assert.equal(button.destructive, true)
    assert.ok(button.confirm.includes(app.name))
    assert.equal(button.run, undefined)
    assert.equal(state.changes.length, 0)
    const next = await button.change()
    assert.deepEqual(state.changes, [
      { userId, clientId: app.clientId, name: app.name, connectedAt: app.connectedAt ?? "" }
    ])
    assert.equal(state.reads, 3)
    assert.ok(next.note.includes(app.name))
    assert.equal(
      rows(next).some((row) => row.title === app.name),
      false
    )
    assert.equal(rows(next).length, 2)
  })
}

test("a changed grant, actor or disabled feature never inherits an approval", async () => {
  for (const mutate of [
    (state) => (state.enabled = false),
    (state) => (state.actor = "different"),
    (state) => (state.row.userId = "another"),
    (state) => state.row.apps.shift(),
    (state) => (state.row.apps[0].connectedAt = "2026-05-03T00:00:00.000Z"),
    (state) => (state.row.apps[0].name = "Updated"),
    (state) => (state.row.apps[0].clientId = "another")
  ]) {
    const { state, open } = fixture()
    const button = disconnect(await open())
    mutate(state)
    const result = await button.change()
    assert.match(result.note, /changed/)
    assert.deepEqual(state.changes, [])
  }
})

test("ambiguous receipts and a retained grant require refresh without replaying the change", async () => {
  for (const patch of [
    { error: true },
    { unchanged: true },
    { receipt: { ok: true, userId: "another" } },
    { receipt: { ok: false } }
  ]) {
    const { state, open } = fixture()
    Object.assign(state, patch)
    const button = disconnect(await open())
    const result = await button.change()
    assert.match(result.note, /Couldn’t confirm/)
    assert.doesNotMatch(JSON.stringify(result), /client-id|user-id/)
    assert.deepEqual(
      result.actions.map((a) => a.title),
      ["Refresh"]
    )
    await result.actions[0].run()
    assert.equal(state.changes.length, 1)
  }
})

test("an invalid owner, foreign URL, duplicate ID or malformed display row fails the whole list", async () => {
  for (const patch of [
    { userId: null },
    { mcpUrl: "https://cloud.codevisor.dev/mcp?x=1" },
    { mcpUrl: "https://invalid.example/mcp" },
    { apps: [first, first] },
    { apps: [{ ...first, connectedAt: "2026" }] },
    { apps: [{ ...first, name: "Bad\nName" }] },
    { apps: [{ ...first, name: "\u202eBanner" }] },
    { apps: [{ ...first, clientId: "" }] },
    { apps: null }
  ]) {
    const { state, open } = fixture()
    Object.assign(state.row, patch)
    const result = await open()
    assert.match(result.note, /Couldn’t load/)
    assert.equal(result.groups, undefined)
    assert.deepEqual(state.changes, [])
  }
})

test("account pagination reuses a verified snapshot and clamps the final page after deletion", async () => {
  const { state, open } = fixture()
  state.row.apps = Array.from({ length: 26 }, (_, i) => ({
    name: "Client " + i,
    clientId: "id/" + i
  }))
  const initial = await open()
  assert.equal(rows(initial).length, 26)
  const next = await initial.actions.find((a) => a.title === "Next").run()
  assert.equal(rows(next)[1].title, "Client 25")
  assert.equal(state.reads, 1)
  const remaining = await disconnect(next, "Client 25").change()
  assert.equal(rows(remaining)[1].title, "Client 0")
  assert.equal(
    remaining.actions.find((a) => a.title === "Previous"),
    undefined
  )
  assert.equal(state.changes[0].clientId, "id/25")
})

test(
  "managed settings require fresh confirmation, with no public IDs on the wire",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const server = await managedServer(t)
    server.pages.set("/v1/cloud", { connected: false })
    server.pages.set("/v1/feature-flags", flags)
    const { state, native } = fixture()
    const cloud = async (op, fields) =>
      op === "status"
        ? { user: { id: userId, name: "Taylor" }, providers: ["credential"] }
        : native(op, fields)
    const client = await managedClient(server.home, "interactive", cloud)
    t.after(() => client.close())
    const read = await pipe(t, client.open)
    const open = async (request) => {
      const result = await read(request)
      assert.doesNotMatch(JSON.stringify(result), /client-id|personal-user-id/)
      return result
    }
    const account = await page(open, start("account"))
    const details = await page(open, action(account, "Manage Account…"))
    assert.equal(state.reads, 0)
    const before = await page(open, action(details, "Manage Agents…"))
    assert.equal(rows(before)[0].copy_mcp, true)
    const confirm = action(before, "Disconnect…")
    assert.deepEqual(await open(line({ ...confirm, confirmed: false })), failure)
    assert.deepEqual(state.changes, [])
    const management = await page(
      open,
      action(await page(open, start("account")), "Manage Account…")
    )
    const panel = await page(open, action(management, "Manage Agents…"))
    assert.deepEqual(await open(line(confirm)), failure)
    assert.deepEqual(state.changes, [])
    const updated = await page(open, action(panel, "Disconnect…"))
    assert.equal(state.changes.length, 1)
    assert.equal(rows(updated)[1].title, "Calendar")
    assert.deepEqual(await open(line(action(panel, "Disconnect…"))), failure)
    assert.equal(state.changes.length, 1)
    assert.ok(server.requests.every((req) => req.startsWith("GET ")))
  }
)
