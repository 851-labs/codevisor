import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt } from "./delivery-fixture.mjs"
import { relativeServer } from "./relative-fixture.mjs"
import { relativeMutation } from "./relative-menu.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }

async function fixture(t, mode = "interactive") {
  const server = await relativeServer(t)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = await pipe(t, client.open, { relative: client.relative })
  const { source, child, navigation, controls } = server
  const menu = async () => (await open(source)).family?.children[0]
  const row = await menu()
  const request = { source, id: child.id, key: row.agent_key, op: "open" }
  const action = (change) => open("@relative:" + JSON.stringify({ ...request, ...change }))
  return { ...server, open, row, menu, action, request, navigation, sent: controls.sent, client }
}

test(
  "the composer can open a verified standalone child as a new tab in its creator workspace",
  local,
  async (t) => {
    const s = await fixture(t)
    assert.equal(s.row.manage, true)
    assert.equal(s.row.attach, true)
    assert.equal(s.row.available, true)
    assert.equal((await s.menu()).agent_key, s.row.agent_key)
    const reply = await s.action()
    assert.equal(reply.ok, true)
    assert.equal(reply.route, "@relative")
    assert.equal(reply.ticket, s.request.key)
    assert.equal(reply.agent_id, s.child.id)
    assert.equal(reply.agent_workspace, "workspace")
    assert.equal(reply.agent_tab.id, s.child.id)
    assert.match(reply.agent_tab.folder, /^tree:/)
    assert.equal(s.sent.length, 1)
    const [{ path, body }] = s.sent
    assert.equal(path, "PUT /v1/workspaces/workspace/panes/" + body.id)
    assert.deepEqual(body, {
      id: body.id,
      providerId: "codevisor",
      paneType: "chat",
      title: "Chat",
      resourceKind: "session",
      resourceId: s.child.id
    })
    assert.equal((await s.action()).ok, false)
    assert.equal(s.sent.length, 1)
    const child = await s.open(s.child.id)
    assert.match(child.lines[0].text, /distance labels/)
    assert.equal(child.family.parent.id, s.source)
    assert.equal(child.family.parent.available, true)
    const reopened = await s.menu()
    assert.equal(reopened.available, true)
    assert.equal(reopened.manage, true)
    assert.notEqual(reopened.agent_key, s.row.agent_key)
  }
)

test("read-only agents expose titles without offering writes", local, async (t) => {
  const s = await fixture(t, "read-only")
  assert.equal(s.row.title, s.child.title)
  assert.equal(s.row.agent_key, undefined)
  assert.equal(s.row.available, false)
  assert.equal(s.client.relative, undefined)
  assert.equal((await s.action({ key: "forged" })).ok, false)
  assert.deepEqual(mutations(s), [])
})

test("rename uses explicit intent and refreshes the agent action key", local, async (t) => {
  const s = await fixture(t)
  const name = "Typography"
  const reply = await s.action({ op: "rename", name })
  assert.equal(reply.ok, true)
  assert.equal(reply.agent_name, name)
  const after = await s.menu()
  assert.equal(after.title, name)
  assert.notEqual(after.agent_key, s.row.agent_key)
  assert.equal((await s.action({ op: "rename", name: "Again" })).ok, false)
  assert.deepEqual(s.sent, [{ path: "rename", body: { title: name, titleIntent: "rename" } }])
})

test("only a confirmed agent archive removes the standalone child", local, async (t) => {
  const s = await fixture(t)
  assert.equal((await s.action({ op: "archive", confirmed: false })).ok, false)
  assert.deepEqual(s.sent, [])
  const row = await s.menu()
  const reply = await s.action({ op: "archive", key: row.agent_key, confirmed: true })
  assert.equal(reply.ok, true)
  assert.equal(reply.agent_archived, true)
  assert.equal(await s.menu(), undefined)
  assert.deepEqual(s.sent, [{ path: "archive", body: {} }])
})

for (const [name, modify] of [
  ["restored pane", (s) => s.attach("published")],
  [
    "foreign workspace",
    (s) => {
      s.child.workspaceId = "different"
    }
  ],
  [
    "replacement session",
    (s) => {
      s.child.createdAt = createdAt
    }
  ],
  [
    "renamed session",
    (s) => {
      s.child.title = "Elsewhere"
    }
  ],
  [
    "detached child",
    (s) => {
      s.child.isDetached = true
    }
  ],
  ["removed source", (s) => s.navigation.panes.splice(0, 1)],
  [
    "new parent",
    (s) => {
      s.child.createdByAgentId = "another"
    }
  ],
  [
    "reassigned root",
    (s) => {
      s.navigation.workspaces[0].rootDirectory = "/tmp/foreign"
    }
  ],
  [
    "private project",
    (s) => {
      s.navigation.projects[0].private = true
    }
  ],
  [
    "bot project",
    (s) => {
      s.navigation.projects[0].isBot = true
    }
  ],
  [
    "cursor rollback",
    (s) => {
      s.navigation.eventCursor--
    }
  ],
  [
    "workspace removal",
    (s) => {
      s.navigation.workspaces[0].isArchived = true
    }
  ]
]) {
  test("an agent tab rejects a stale offer after " + name, local, async (t) => {
    const s = await fixture(t)
    modify(s)
    assert.equal((await s.action()).ok, false)
    assert.deepEqual(mutations(s), [])
    assert.deepEqual(s.sent, [])
  })
}

test(
  "an existing pane arriving after launch can be adopted without publishing it again",
  local,
  async (t) => {
    const s = await fixture(t)
    s.attach("published")
    const target = await s.menu()
    assert.equal(target.available, true)
    assert.equal(target.attach, true)
    assert.equal(target.manage, undefined)
    assert.notEqual(target.agent_key, s.row.agent_key)
    const receipt = await s.action({ key: target.agent_key })
    assert.equal(receipt.ok, true)
    assert.equal(receipt.agent_tab.id, s.child.id)
    assert.deepEqual(s.sent, [])
    assert.deepEqual(mutations(s), [])
  }
)

test(
  "a conflicting receipt cannot publish a tab to the client or replay its write",
  local,
  async (t) => {
    const s = await fixture(t)
    s.controls.afterSave = (_, receipt) => {
      receipt.resourceId = "different"
    }
    assert.equal((await s.action()).ok, false)
    assert.equal((await s.action()).ok, false)
    assert.equal(s.sent.length, 1)
  }
)

test("the relative writer accepts only exact chat pane, rename and archive payloads", () => {
  const id = "31effd7a-4779-44bc-b7e0-c450099d604d"
  const path = "workspaces/workspace/panes/" + id
  const pane = {
    id,
    providerId: "codevisor",
    paneType: "chat",
    title: "Chat",
    resourceKind: "session",
    resourceId: "child"
  }
  assert.equal(relativeMutation("PUT", path, pane).status, 200)
  for (const change of [
    { id: "changed" },
    { title: "extra" },
    { providerId: "other" },
    { resourceKind: "file" },
    { paneType: "terminal" }
  ]) {
    assert.throws(() => relativeMutation("PUT", path, { ...pane, ...change }))
  }
  assert.throws(() => relativeMutation("PATCH", "sessions/a", { title: "Name" }))
  assert.throws(() => relativeMutation("DELETE", "agents/a/archive", {}))
  assert.throws(() => relativeMutation("POST", "agents/a/archive", { cascade: true }))
})

test(
  "an attached side agent can be renamed and archived independently of the main workspace",
  local,
  async (t) => {
    const s = await fixture(t)
    assert.equal((await s.action()).ok, true)
    const side = await s.menu()
    assert.equal(side.manage, true)
    assert.equal(side.attach, undefined)
    assert.equal(
      (await s.action({ key: side.agent_key, op: "rename", name: "Review notes" })).ok,
      true
    )
    const renamed = await s.menu()
    assert.equal(renamed.title, "Review notes")
    assert.equal(
      (await s.action({ key: renamed.agent_key, op: "archive", confirmed: true })).ok,
      true
    )
    assert.equal(await s.menu(), undefined)
    assert.equal(s.navigation.workspaces[0].isArchived, false)
    assert.equal(s.navigation.sessions[0].isArchived, undefined)
    assert.equal(s.navigation.panes.length, 1)
    assert.equal(s.navigation.panes[0].resourceId, s.source)
    assert.deepEqual(s.sent.map((r) => r.path).slice(1), ["rename", "archive"])
  }
)

for (const [name, change] of [
  [
    "main workspace",
    (s) => {
      s.navigation.workspaces[0].mainSessionId = s.child.id
    }
  ],
  [
    "removed verified main",
    (s) => {
      delete s.navigation.workspaces[0].mainSessionId
    }
  ],
  [
    "replacement pane",
    (s) => {
      s.navigation.panes[1].createdAt = createdAt
    }
  ],
  [
    "reassigned pane",
    (s) => {
      s.navigation.panes[1].workspaceId = "elsewhere"
    }
  ]
]) {
  test("a former side chat cannot be archived after it becomes a " + name, local, async (t) => {
    const s = await fixture(t)
    assert.equal((await s.action()).ok, true)
    const key = (await s.menu()).agent_key
    assert.ok(key)
    change(s)
    assert.equal((await s.action({ key, op: "archive", confirmed: true })).ok, false)
    assert.equal(s.sent.length, 1)
  })
}
