import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleRelative } from "./remote-relatives-fixture.mjs"
import { studio } from "./sandbox-fixture.mjs"

async function fixture(t, attached = false) {
  const f = await activeOffice(t)
  const model = exampleRelative(f.data, attached)
  const { child, source } = model
  const refresh = async () => (await f.room.prepare(false)).apply()
  if (attached) await refresh()
  const offer = async () =>
    (await f.relay(f.id)).family?.children.find((row) => row.id === child.id)
  const command = (row, op, extra = {}) =>
    f.relay(
      "@relative:" +
        JSON.stringify({ source: source.id, id: child.id, key: row.agent_key, op, ...extra })
    )
  const row = await offer()
  t.after(() => {
    assert.deepEqual(f.pair.errors, [])
    assert.deepEqual(f.local, [])
  })
  return { ...f, ...model, offer, command, row, refresh }
}

test(
  "a workspace-less agent opens on its parent machine with one verified pane and its own chat",
  mac,
  async (t) => {
    const f = await fixture(t)
    assert.ok(f.row?.attach && f.row.available, JSON.stringify(f.row))
    const prior = await f.room.prepare(false)
    const result = await f.command(f.row, "open")
    assert.equal(result.ok, true, JSON.stringify({ result, writes: f.writes }))
    assert.equal(result.agent_workspace, f.workspace)
    assert.equal(result.agent_id, f.child.id)
    const work = f.room.snapshot().workspaces[0]
    assert.equal(result.agent_tab.folder, work.home.folder)
    assert.equal(work.tabs.length, 1)
    assert.equal(work.home.id, f.id)
    assert.throws(() => prior.apply())
    assert.equal((await f.command(f.row, "open")).ok, false)
    assert.equal(f.writes.length, 1)
    const [sent] = f.writes
    assert.equal(sent.method, "PUT")
    assert.equal(sent.route, "workspaces/" + f.workspace + "/panes/" + sent.body.id)
    assert.equal(sent.body.resourceId, f.child.id)
    await f.refresh()
    assert.equal(f.room.snapshot().workspaces[0].tabs[0].id, f.child.id)
    const chat = await f.relay(f.child.id)
    assert.equal(chat.ok, true)
    assert.equal(chat.family.parent.id, f.id)
    assert.equal(chat.family.parent.available, true)
    assert.equal((await f.offer()).attach, undefined)
  }
)

test(
  "an existing remote child can be renamed and archived without losing its parent",
  mac,
  async (t) => {
    const f = await fixture(t, true)
    assert.ok(f.row.manage && !f.row.attach)
    const prior = await f.room.prepare(false)
    const name = "Garden review"
    const renamed = await f.command(f.row, "rename", { name })
    assert.equal(renamed.agent_name, name, JSON.stringify({ renamed, writes: f.writes }))
    assert.equal(f.room.snapshot().workspaces[0].tabs[0].title, name)
    assert.deepEqual(f.writes[0], {
      method: "PATCH",
      route: "sessions/" + f.child.id,
      body: { title: name, titleIntent: "rename" }
    })
    assert.throws(() => prior.apply())
    assert.equal((await f.command(f.row, "archive", { confirmed: true })).ok, false)
    await f.refresh()
    const next = await f.offer()
    assert.equal(next.title, name)
    const archived = await f.command(next, "archive", { confirmed: true })
    assert.equal(archived.agent_archived, true, JSON.stringify({ archived, writes: f.writes }))
    assert.equal(f.room.snapshot().workspaces[0].tabs.length, 0)
    assert.equal(f.room.routes.has(f.child.id), false)
    assert.equal(f.room.routes.get(f.id), f.original)
    await f.refresh()
    assert.equal(f.writes.length, 2)
    assert.deepEqual(f.writes[1], {
      method: "POST",
      route: "agents/" + f.child.id + "/archive",
      body: {}
    })
    assert.equal(await f.offer(), undefined)
  }
)

test("a remote child that moves after the picker opens never steals a pane", mac, async (t) => {
  const f = await fixture(t)
  f.child.createdByAgentId = "unrelated"
  assert.equal((await f.command(f.row, "open")).ok, false)
  assert.deepEqual(f.writes, [])
  assert.equal(f.room.routes.has(f.child.id), false)
})
test(
  "a child opened by another client can be reselected without a second pane write",
  mac,
  async (t) => {
    const f = await fixture(t)
    f.attach("created-elsewhere")
    const next = await f.offer()
    assert.ok(next.attach)
    const result = await f.command(next, "open")
    assert.equal(result.ok, true)
    assert.equal(result.agent_id, f.child.id)
    assert.deepEqual(f.writes, [])
  }
)

test(
  "an uncertain pane receipt cannot install a new chat or repeat the mutation",
  mac,
  async (t) => {
    const f = await fixture(t)
    f.controls.after = (reply) => {
      reply.value.id = "wrong"
    }
    for (let n = 0; n < 2; n++) assert.equal((await f.command(f.row, "open")).ok, false)
    assert.equal(f.writes.length, 1)
    assert.equal(f.room.routes.has(f.child.id), false)
    await f.refresh()
    assert.ok(f.room.routes.has(f.child.id))
  }
)
test(
  "a sandbox excludes outside descendants and disables agent management for its partial navigation",
  mac,
  async (t) => {
    const f = await studio(t)
    const { relay, launch } = await f.open()
    const result = await launch()
    const { id } = result.workspace.home
    const { child, attach, writes } = exampleRelative(f.data)
    assert.equal((await relay(id)).family, undefined)
    attach("registered")
    const page = await relay(id)
    const item = page.family?.children[0]
    assert.equal(item.id, child.id)
    assert.equal(item.manage, undefined)
    assert.deepEqual(writes, [])
  }
)
