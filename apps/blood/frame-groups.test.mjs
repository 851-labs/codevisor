import assert from "node:assert/strict"
import { test } from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const local = { id: "local", name: "Mac", online: true, isCurrent: true }
const peer = { id: "extra", name: "Do not forward", online: false, isCurrent: false }

async function rosterFixture(t, machines) {
  let reads = 0
  const fixture = await localServer(t, {
    routes: {
      "GET /v1/machines": () => {
        reads++
        return machines ? { status: 200, body: { machines } } : { status: 501, body: {} }
      }
    }
  })
  fixture.pages.delete("/v1/machines")
  const open = async (frame) => {
    const client = await worktree(fixture.root, { frame })
    t.after(() => client.close())
    assert.equal(client.submit, undefined)
    assert.equal(client.start, undefined)
    return client.snapshot
  }
  return { ...fixture, reads: () => reads, open }
}

test("local worktree and comparison frames use cached presence for grouping only", async (t) => {
  const fixture = await rosterFixture(t, [local, peer])
  for (const frame of [undefined, { worktree: [true], size: "1280x820" }]) {
    const snapshot = await fixture.open(frame)
    assert.equal(snapshot.grouping, "machine")
    assert.equal(snapshot.workspaces.length, 1)
    assert.doesNotMatch(JSON.stringify(snapshot), /Do not forward/)
  }
  assert.equal(fixture.reads(), 2)
})

test("preferences win over the roster and no destination comes from the roster", async (t) => {
  const fixture = await rosterFixture(t, [local, peer])
  fixture.pages.get("/v1/sync/client-preferences").entries.push({
    key: "sidebar.grouping",
    value: "flat",
    timestamp: { wallMs: 1, counter: 0, deviceId: "test" }
  })
  assert.equal((await fixture.open()).grouping, "flat")
  assert.equal(fixture.reads(), 1)
})

test("settings, hidden sidebars and bot frames need no roster", async (t) => {
  const fixture = await rosterFixture(t, [local, peer])
  for (const frame of [{ settings: "general" }, { "hide-sidebar": true }, { bots: [true] }]) {
    await fixture.open({ worktree: [true], size: "1280x820", ...frame })
  }
  assert.equal(fixture.reads(), 0)
})

test("a server without a roster can still render a flat workspace list", async (t) => {
  const fixture = await rosterFixture(t)
  const snapshot = await fixture.open()
  assert.equal(snapshot.grouping, "flat")
  assert.equal(snapshot.workspaces.length, 1)
  assert.equal(fixture.reads(), 1)
})

test("the sidebar keeps current empty sections in position order without projecting membership metadata", async (t) => {
  const fixture = await rosterFixture(t, [local, peer])
  const navigation = fixture.pages.get("/v1/navigation")
  const timestamp = { wallMs: 1, counter: 0, deviceId: "never on the wire" }
  const section = (id, name, position) => ({
    key: "section:" + id,
    timestamp,
    value: { name, position }
  })
  const old = section("removed", "Removed", "05")
  fixture.pages.set("/v1/sync/workspace-sections", {
    namespace: "workspace-sections",
    entries: [
      section("second", "  Photos  ", "ab"),
      section("first", "Reports", "09"),
      { key: "member:" + navigation.workspaces[0].id, value: { section: "second" }, timestamp },
      old,
      { ...old, deleted: true, timestamp: { ...timestamp, counter: 1 } },
      section("broken", "Hidden\nControl", "0a"),
      section("wrong", "Bad order", "zz")
    ]
  })
  const snapshot = await fixture.open()
  assert.deepEqual(snapshot.sections, [
    { key: "section:first", title: "Reports" },
    { key: "section:second", title: "Photos" }
  ])
  assert.equal(snapshot.workspaces[0].section, "section:second")
  assert.doesNotMatch(JSON.stringify(snapshot), /never on the wire|Hidden|Bad order|Removed/)
})
