import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { activeOffice, choice, mac } from "./machine-reader-fixture.mjs"
import { studio } from "./sandbox-fixture.mjs"

function sidePlan(room, extra = {}) {
  const page = room.snapshot()
  const work = page.workspaces[0]
  assert.equal(work.side_project, "project")
  return {
    ...choice,
    project: work.side_project,
    run_location: "sideChat",
    workspace: work.id,
    ticket: page.launch,
    effort: "high",
    text: "Review the materials.",
    files: [],
    retry: false,
    ...extra
  }
}
async function sandbox(t) {
  const f = await studio(t)
  const { relay, launch, page } = await f.open()
  const result = await launch()
  assert.equal(result.delivery, "accepted")
  const room = f.fleet.resolve(page.key)
  return {
    ...f,
    relay,
    room,
    id: result.workspace.home.id,
    nav: f.data.nav,
    original: room.routes.get(result.workspace.home.id)
  }
}

for (const [name, connect] of [
  ["machine", activeOffice],
  ["sandbox", sandbox]
]) {
  test(
    "a side chat on a connected " + name + " keeps the main chat and selected checkout",
    mac,
    async (t) => {
      const f = await connect(t)
      const request = sidePlan(f.room)
      const previous = f.nav.workspaces[0].mainSessionId
      const count = f.data.log.length
      const issue = () => f.relay("@launch:" + JSON.stringify(request))
      const reply = await issue()
      assert.equal(reply.delivery, "accepted", JSON.stringify(reply))
      const row = f.room.snapshot().workspaces[0]
      const id = reply.side.id
      assert.deepEqual(
        row.tabs.map((tab) => tab.id),
        [id]
      )
      assert.equal(row.home.id, previous)
      assert.equal(row.home.folder, reply.side.folder)
      assert.equal(f.room.routes.get(f.id), f.original)
      assert.notEqual(id, previous)
      assert.equal(f.room.routes.get(id).root, f.data.path)
      assert.equal(f.nav.workspaces.length, 1)
      assert.equal(f.nav.workspaces[0].mainSessionId, previous)
      assert.deepEqual(
        f.data.log.slice(count).map((item) => item.route),
        ["sessions", "sessions/" + id + "/prompt"]
      )
      const { body } = f.data.log[count]
      assert.equal(body.harnessAccountId, "sample-account")
      assert.equal(body.workspaceId, request.workspace)
      assert.equal(body.projectId, "project")
      assert.equal(body.deferAgentSession, true)
      assert.equal(f.data.log[count + 1].body.messageId, request.ticket)
      assert.deepEqual(await issue(), reply)
      assert.equal(f.data.log.length, count + 2)
      const stage = await f.room.prepare(false)
      stage.apply()
      const next = f.room.snapshot().workspaces[0]
      assert.equal(next.tabs[0].folder, next.home.folder)
      assert.equal(f.room.routes.get(f.id), f.original)
      assert.deepEqual(f.local, [])
      assert.deepEqual(f.pair.errors, [])
    }
  )
}
for (const [name, connect] of [
  ["machine", activeOffice],
  ["sandbox", sandbox]
]) {
  test(
    "model inspection on a " + name + " uses the side destination and survives a sidebar refresh",
    mac,
    async (t) => {
      const f = await connect(t)
      const request = sidePlan(f.room)
      const route = "@parameters:" + JSON.stringify({ ...choice, workspace: request.workspace })
      let reply
      for (let i = 0; i < 120; i++) {
        reply = await f.relay(route)
        if (!reply.waiting) break
        await setImmediate()
      }
      assert.ok(reply.ok && !reply.waiting, JSON.stringify(reply))
      assert.equal(reply.catalog[0].id, "codex")
      const refresh = await f.room.prepare(false)
      refresh.apply()
      assert.equal((await f.relay("@launch:" + JSON.stringify(request))).delivery, "accepted")
      assert.equal(f.data.log.at(-1).body.text, request.text)
      assert.deepEqual(f.local, [])
      assert.deepEqual(f.pair.errors, [])
    }
  )
}

for (const [description, mutate] of [
  [
    "replaced checkout",
    (f) => {
      f.nav.checkouts[0].createdAt = "2019-06-19T18:26:04.000Z"
    }
  ],
  [
    "archived main",
    (f) => {
      f.nav.sessions[0].archivedAt = "2026-04-12T17:59:11.000Z"
    }
  ],
  [
    "wrong workspace",
    (f, request) => {
      request.workspace = "other"
    }
  ],
  [
    "nearby project",
    (f, request) => {
      request.project = "other"
    }
  ],
  [
    "replacement account",
    (f) => {
      f.account.userId = "changed"
    }
  ],
  [
    "reassigned main",
    (f) => {
      f.nav.workspaces[0].mainSessionId = "missing"
    }
  ],
  [
    "bot ownership",
    (f) => {
      f.nav.workspaces[0].isBot = true
    }
  ]
]) {
  test("a remote side chat cannot launch after " + description, mac, async (t) => {
    const f = await activeOffice(t)
    const request = sidePlan(f.room)
    const count = f.data.log.length
    mutate(f, request)
    const reply = await f.relay("@launch:" + JSON.stringify(request))
    assert.notEqual(reply.delivery, "accepted")
    assert.equal(reply.side, undefined)
    assert.equal(f.data.log.length, count)
    assert.deepEqual(f.local, [])
  })
}

test("a new side tab supersedes a pending sidebar snapshot for that room", mac, async (t) => {
  const f = await activeOffice(t)
  const before = await f.room.prepare(true)
  const request = sidePlan(f.room)
  const reply = await f.relay("@launch:" + JSON.stringify(request))
  assert.equal(reply.delivery, "accepted")
  assert.throws(() => before.apply())
  assert.equal(f.room.snapshot().workspaces[0].tabs[0].id, reply.side.id)
  assert.equal(f.room.snapshot().launch, reply.next)
  assert.notEqual(reply.next, request.ticket)
  assert.deepEqual(f.local, [])
})

test(
  "a connected worktree opens the side chat in its own branch and verifies the registration",
  mac,
  async (t) => {
    const f = await activeOffice(t, "newWorktree")
    const request = sidePlan(f.room)
    const parent = f.id
    const { path, name } = f.data.worktree
    const count = f.data.log.length
    const reply = await f.relay("@launch:" + JSON.stringify(request))
    assert.equal(reply.delivery, "accepted", JSON.stringify(reply))
    assert.equal(f.data.log[count].body.worktreeName, name)
    assert.equal(f.room.routes.get(reply.side.id).root, path)
    assert.equal(f.room.snapshot().workspaces[0].home.id, parent)
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  }
)

test("a replaced remote worktree registration cannot receive a side chat", mac, async (t) => {
  const f = await activeOffice(t, "newWorktree")
  const request = sidePlan(f.room)
  const count = f.data.log.length
  f.data.worktree.id = "different"
  const reply = await f.relay("@launch:" + JSON.stringify(request))
  assert.notEqual(reply.delivery, "accepted")
  assert.equal(f.data.log.length, count)
  assert.deepEqual(f.local, [])
  assert.deepEqual(f.pair.errors, [])
})
