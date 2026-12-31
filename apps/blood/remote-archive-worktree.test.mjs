import assert from "node:assert/strict"
import { posix } from "node:path"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { archiveServer } from "./remote-archive-fixture.mjs"
import { folderOffice } from "./remote-folder-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

async function tree(t) {
  const f = await activeOffice(t, "newWorktree")
  const { data, nav, relay } = f
  const site = folderOffice(data)
  const server = archiveServer(data)
  server.trees.push(data.worktree)
  for (let path = data.worktree.path; path !== "/"; path = posix.dirname(path))
    site.folders.add(path)
  const [row] = nav.workspaces
  const request = (archived, ticket = "") =>
    relay("@archive:" + JSON.stringify({ id: row.id, name: row.name, archived, ticket }))
  const events = []
  const scenario = {}
  data.restore = (route, headers) => {
    events.push([route, headers.accept])
    const id = nav.eventCursor
    const record = {
      id,
      globalEventId: id,
      previousEventId: id - 1,
      kind: "workspace.updated",
      subjectId: row.id,
      serverId: row.serverId,
      createdAt: "2026-12-28T07:12:00.000Z",
      payload: { ...row, ...scenario.change }
    }
    const bytes =
      "id: " + id + "\nevent: workspace.updated\ndata: " + JSON.stringify(record) + "\n\n"
    return { bytes, ...scenario.reply }
  }
  async function archive() {
    const before = await request(false)
    assert.equal(before.delivery, "review")
    assert.equal(before.worktree, true)
    assert.equal((await request(false, before.ticket)).delivery, "complete")
    assert.deepEqual(events, [])
  }
  return { ...f, site, server, request, archive, scenario, events }
}

for (const { name, change, reply, delivery } of [
  { name: "complete", change: {}, reply: {}, delivery: "complete" },
  {
    name: "warning",
    change: { archiveRestoreIncomplete: true },
    reply: {},
    delivery: "incomplete"
  },
  { name: "a different workspace", change: { id: "other" }, reply: {}, delivery: "unverified" },
  {
    name: "invalid event stream",
    change: {},
    reply: { type: "text/plain", end: true },
    delivery: "unverified"
  },
  {
    name: "truncated reply",
    change: {},
    reply: { bytes: "id: 1\n", end: true },
    delivery: "unverified"
  },
  { name: "invalid status", change: {}, reply: { status: 206, end: true }, delivery: "unverified" }
]) {
  test("connected worktree restore checks the saved cursor for " + name, mac, async (t) => {
    const f = await tree(t)
    await f.archive()
    const review = await f.request(true)
    assert.equal(review.delivery, "review")
    assert.equal(review.worktree, true)
    const cursor = f.nav.eventCursor
    f.scenario.change = change
    f.scenario.reply = reply
    const result = await f.request(true, review.ticket)
    assert.equal(result.delivery, delivery)
    assert.equal(result.workspace.home.id, f.id)
    assert.deepEqual(f.events, [["events?since=" + cursor, "text/event-stream"]])
    assert.equal(f.server.writes.length, 2)
    assert.equal((await f.request(true, review.ticket)).ok, false)
    assert.deepEqual(f.local, [])
  })
}

test("a removed worktree can be restored only if the destination remains empty", mac, async (t) => {
  const f = await tree(t)
  await f.archive()
  f.server.trees = []
  f.site.folders.delete(f.data.worktree.path)
  const review = await f.request(true)
  assert.equal(review.delivery, "review")
  f.site.folders.add(f.data.worktree.path)
  assert.equal((await f.request(true, review.ticket)).delivery, "rejected")
  assert.equal(f.server.writes.length, 1)
  assert.deepEqual(f.events, [])
})

test(
  "stale remote worktree names and branch choices invalidate a destructive review",
  mac,
  async (t) => {
    const f = await tree(t)
    const review = await f.request(false)
    assert.equal(review.delivery, "review")
    f.server.trees = [{ ...f.data.worktree, branch: "different" }]
    assert.equal((await f.request(false, review.ticket)).delivery, "rejected")
    assert.deepEqual(f.server.writes, [])
    assert.deepEqual(f.events, [])
  }
)

test("workspace restore replay has a specific cursor, a single method and no sandbox access", () => {
  const path = "events?since=73"
  assert.equal(remoteRoute(path, "GET", false, false, 73), true)
  assert.equal(remoteRoute(path, "GET", false), false)
  assert.equal(remoteRoute(path, "POST", false, false, 73), false)
  assert.equal(remoteRoute(path, "GET", false, true, 73), false)
  assert.equal(remoteRoute(path, "GET", true, false, 73), false)
  assert.equal(remoteRoute(path, "GET", false, false, 72), false)
  assert.equal(remoteRoute(path + "&full=1", "GET", false, false, 73), false)
  for (const n of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, "73"])
    assert.equal(remoteRoute("events?since=" + n, "GET", false, false, n), false)
})
