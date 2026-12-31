import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { archiveOffice } from "./remote-archive-fixture.mjs"

test(
  "archived conversations are offered by their own connected computer without interactive routes",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const route = archiveOffice(f.data)
    const { machine_page } = await f.join()
    const [row] = machine_page.workspaces
    assert.equal(row?.archived, true)
    assert.equal(row.home.id, route)
    assert.equal(row.home.kind, "chat")
    assert.equal(f.room.routes.has(f.id), false)
    assert.equal((await f.relay(f.id)).ok, false)
    const chat = await f.relay(route)
    assert.equal(chat.route, route)
    assert.equal(chat.ok, true)
    assert.ok(chat.lines.some((line) => line.text === "Open the drawings."))
    assert.deepEqual(Object.keys(chat).toSorted(), ["lines", "ok", "route"])
    assert.deepEqual(f.local, [])
  }
)

test(
  "a hidden archive is rejected before reading detail and a restored chat reclaims its original route",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const route = archiveOffice(f.data)
    assert.equal((await f.relay(route)).ok, false)
    const refresh = await f.room.prepare(false)
    assert.ok(refresh.changed)
    assert.equal(refresh.visible[0]?.archived, true)
    refresh.apply()
    assert.equal((await f.relay(route)).ok, true)
    archiveOffice(f.data, false)
    assert.equal((await f.relay(route)).ok, false)
    const restored = await f.room.prepare(false)
    restored.apply()
    assert.equal(f.room.snapshot().workspaces[0].home.id, f.id)
    assert.equal((await f.relay(f.id)).ok, true)
    assert.equal((await f.relay(route)).ok, false)
  }
)

test("an archive changed during detail loading never displays a late answer", mac, async (t) => {
  const f = await activeOffice(t)
  const route = archiveOffice(f.data)
  await f.join()
  const get = f.data.get
  let changed = false
  f.data.get = async (path) => {
    const result = structuredClone(await get(path))
    if (path === "sessions/" + f.id) {
      changed = true
      archiveOffice(f.data, false)
    }
    return result
  }
  const stale = await f.relay(route)
  assert.equal(changed, true)
  assert.equal(stale.ok, false)
  assert.deepEqual(stale.lines ?? [], [])
})

test(
  "an archive with no tabs cannot block machine selection or retain a previous history",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const route = archiveOffice(f.data)
    const first = await f.join()
    assert.ok(first.machine_page.workspaces[0].home)
    f.nav.panes = []
    f.nav.eventCursor++
    const next = await f.join()
    const [empty] = next.machine_page.workspaces
    assert.equal(empty.id, f.nav.workspaces[0].id)
    assert.equal(empty.home, null)
    assert.deepEqual(empty.tabs, [])
    assert.equal((await f.relay(route)).ok, false)
    f.nav.workspaces[0].archivedAt = "2026-12-19T12:00:00Z"
    f.nav.eventCursor++
    const replacement = await f.room.prepare(false)
    assert.equal(replacement.changed, true)
    assert.notEqual(replacement.visible[0].archive_stamp, empty.archive_stamp)
  }
)

test(
  "an archived terminal and browser are inert and a mismatched account cannot open a chat",
  mac,
  async (t) => {
    const f = await activeOffice(t)
    const route = archiveOffice(f.data)
    const original = f.nav.panes[0]
    for (const paneType of ["terminal", "browser"])
      f.nav.panes.push({
        id: paneType,
        providerId: "codevisor",
        paneType,
        workspaceId: original.workspaceId,
        createdAt: original.createdAt
      })
    const { machine_page } = await f.join()
    const row = machine_page.workspaces[0]
    assert.deepEqual(row.tabs.map((tab) => tab.id).toSorted(), [
      "archive:browser",
      "archive:terminal"
    ])
    for (const tab of row.tabs) {
      assert(!tab.terminal_access)
      assert.deepEqual(await f.relay(tab.id), { route: tab.id, ok: true, lines: [] })
    }
    f.account.userId = "changed"
    assert.equal((await f.relay(route)).ok, false)
  }
)
