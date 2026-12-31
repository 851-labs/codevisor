import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { archiveServer } from "./remote-archive-fixture.mjs"
import { archiveMutation } from "./remote-archive-request.mjs"
import { folderOffice } from "./remote-folder-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

async function office(t) {
  const f = await activeOffice(t)
  const site = folderOffice(f.data)
  const server = archiveServer(f.data)
  const row = f.room.snapshot().workspaces[0]
  const request = (archived = false, ticket = "") =>
    "@archive:" + JSON.stringify({ id: row.id, name: row.name, archived, ticket })
  return { ...f, site, server, row, request }
}

test(
  "an explicit connected archive and restore move the same workspace between active and retired chats",
  mac,
  async (t) => {
    const f = await office(t)
    const { row, server, relay, request } = f
    assert.equal(row.archive_control, true)
    const review = await relay(request())
    assert.equal(review.delivery, "review")
    assert.equal(review.worktree, false)
    assert.equal(server.writes.length, 0)
    const approved = request(false, review.ticket)
    const result = await relay(approved)
    assert.equal(result.delivery, "complete")
    assert.equal(result.workspace.archived, true)
    assert.equal(result.workspace.archive_control, true)
    assert.deepEqual(server.tasks, [{ ids: [f.id], until: ["idle"], timeoutMs: 0 }])
    assert.deepEqual(server.writes, [
      { method: "POST", path: "workspaces/" + row.id + "/archive", body: {} }
    ])
    assert.equal((await relay(approved)).delivery, "rejected")
    const key = result.workspace.home.id
    assert.equal((await relay(f.id)).ok, false)
    assert.ok((await relay(key)).lines.some((line) => line.text === "Open the drawings."))
    const restore = await relay(request(true))
    assert.equal(restore.delivery, "review")
    const next = await relay(request(true, restore.ticket))
    assert.equal(next.delivery, "complete")
    assert.equal(next.workspace.home.id, f.id)
    assert.equal(next.workspace.archive_control, true)
    assert.equal(next.workspace.side_launch, f.room.snapshot().launch)
    assert.ok(next.workspace.side_launch)
    assert.equal((await relay(key)).ok, false)
    assert.equal((await relay(f.id)).ok, true)
    assert.equal(server.writes.length, 2)
    assert.deepEqual(server.writes[1], {
      method: "PATCH",
      path: "workspaces/" + row.id,
      body: { isArchived: false }
    })
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.site.writes, [])
  }
)

test("the connected archive writer accepts only immediate idle checks, archive, and restore requests", () => {
  const idle = { ids: ["session"], until: ["idle"], timeoutMs: 0 }
  const operations = [
    { method: "POST", path: "sessions/wait", body: idle },
    { method: "POST", path: "workspaces/project/archive", body: {} },
    { method: "PATCH", path: "workspaces/project", body: { isArchived: false } }
  ]
  for (const { method, path, body } of operations) {
    assert.equal(archiveMutation(method, path, body), true)
    assert.equal(remoteRoute(path, method, false), true)
    assert.equal(remoteRoute(path, method, true), false)
    assert.equal(archiveMutation(method, path, { ...body, confirmed: true }), false)
    assert.equal(archiveMutation("PUT", path, body), false)
    assert.equal(archiveMutation(method, path + "?more", body), false)
  }
  assert.equal(archiveMutation("POST", "sessions/wait", { ...idle, ids: ["one", "two"] }), false)
  assert.equal(archiveMutation("POST", "sessions/wait", { ...idle, timeoutMs: 100 }), false)
  assert.equal(archiveMutation("PATCH", "workspaces/project", { isArchived: true }), false)
  assert.equal(archiveMutation("POST", "workspaces/../workspace/archive", {}), false)
})

for (const [reason, alter] of [
  [
    "a replaced root",
    (f) => {
      f.nav.checkouts[0].createdAt = "2026-02-16T09:04:00Z"
    }
  ],
  ["an aliased ancestor", (f) => f.site.links.add("/srv")],
  ["a hidden project", (f) => f.site.folders.delete(f.data.path)],
  ["a case-colliding folder", (f) => f.site.folders.add(f.site.home + "/PROJECT")],
  ["a missing project", (f) => f.nav.projects.splice(0)],
  [
    "a newly busy chat",
    (f) => {
      f.nav.sessions[0].sidebarState = "working"
    }
  ],
  [
    "an uncertain idle response",
    (f) => {
      f.server.idle = () => ({ timedOut: true })
    }
  ],
  [
    "a new tool approval",
    (f) => {
      f.server.idle = (response) => {
        response.sessions[0].pendingQuestion = { id: "request" }
        return response
      }
    }
  ],
  [
    "a rename",
    (f) => {
      f.nav.workspaces[0].name = "Changed"
    }
  ],
  [
    "a foreign owner",
    (f) => {
      f.nav.workspaces[0].serverId = "other"
    }
  ],
  [
    "a reassigned location",
    (f) => {
      f.nav.projects[0].locations[0].id = "second"
    }
  ],
  [
    "another pane revision",
    (f) => {
      f.nav.panes[0].revision++
    }
  ],
  [
    "an overlapping worktree",
    (f) => {
      f.server.trees.push({ serverId: f.nav.workspaces[0].serverId, path: f.data.path })
    }
  ]
]) {
  test("the remote archive review expires after " + reason, mac, async (t) => {
    const f = await office(t)
    const review = await f.relay(f.request())
    assert.equal(review.delivery, "review")
    alter(f)
    const line = f.request(false, review.ticket)
    assert.equal((await f.relay(line)).ok, false)
    assert.equal((await f.relay(line)).ok, false)
    assert.deepEqual(f.server.writes, [])
    assert.deepEqual(f.local, [])
  })
}

test(
  "a quiet workspace refresh keeps a connected confirmation valid on that machine only",
  mac,
  async (t) => {
    const f = await office(t)
    const review = await f.relay(f.request())
    const prepared = await f.room.prepare(false)
    prepared.apply()
    const line = f.request(false, review.ticket)
    const receipt = await f.relay(line)
    assert.equal(receipt.delivery, "complete")
    assert.equal(f.server.writes.length, 1)
    const publish = await f.room.prepare(false)
    assert.equal(publish.changed, true)
    assert.ok(publish.visible.some((row) => row.archived && row.id === f.row.id))
    assert.equal((await f.room.prepare(false)).changed, true)
    publish.apply()
    assert.equal((await f.room.prepare(false)).changed, false)
    const other = await office(t)
    assert.equal((await other.relay(other.request(false, review.ticket))).ok, false)
    assert.equal(other.server.writes.length, 0)
  }
)

test(
  "a lost archive receipt verifies the move, reports uncertainty and cannot repeat the change",
  mac,
  async (t) => {
    const f = await office(t)
    f.server.result = () => ({ status: 500, value: {} })
    const review = await f.relay(f.request())
    const line = f.request(false, review.ticket)
    const result = await f.relay(line)
    assert.equal(result.delivery, "unverified")
    assert.equal(result.workspace.archived, true)
    assert.equal((await f.relay(line)).ok, false)
    assert.equal(f.server.writes.length, 1)
  }
)

test(
  "a failed change without a matching readback leaves the chat active and disables replay",
  mac,
  async (t) => {
    const f = await office(t)
    f.server.reject = true
    const review = await f.relay(f.request())
    const line = f.request(false, review.ticket)
    const result = await f.relay(line)
    assert.equal(result.delivery, "unknown")
    assert.equal((await f.relay(line)).ok, false)
    assert.equal((await f.relay(f.id)).ok, true)
    assert.equal(f.server.writes.length, 1)
  }
)
