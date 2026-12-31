import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { workspaceNameChange } from "./rename-workspace.mjs"

const name = "Lake House · 天井 🌿"
const rejected = { route: "@rename", ok: false }

async function office(t) {
  const f = await activeOffice(t)
  const row = f.room.snapshot().workspaces[0]
  const workspace = f.nav.workspaces.find((w) => w.id === row.id)
  const writes = []
  const request = (fields = {}) =>
    "@rename:" + JSON.stringify({ id: row.id, before: row.name, name, ...fields })
  const receipt = { route: "@rename", ok: true, key: row.id, name, main_session_id: f.id }
  const save = (path, body) => {
    writes.push({ path, body })
    const value = { ...workspace, ...body }
    Object.assign(workspace, value)
    f.nav.eventCursor++
    return { status: 200, value }
  }
  f.data.rename = save
  return { ...f, workspace, row, writes, request, save, receipt }
}

test("renaming an Upstairs workspace only patches its owning machine", mac, async (t) => {
  const f = await office(t)
  assert.equal(f.row.rename, true)
  assert.equal(f.launch.workspace.rename, true)
  const route = f.request()
  const reply = await f.relay(route)
  assert.deepEqual(
    reply,
    f.receipt,
    JSON.stringify({ reply, writes: f.writes, errors: f.pair.errors })
  )
  assert.deepEqual(f.writes, [
    { path: "workspaces/" + f.row.id, body: { name, hasCustomName: true } }
  ])
  assert.deepEqual(await f.relay(route), f.receipt)
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.local, [])
  const update = await f.room.prepare(false)
  update.apply()
  const row = f.room.snapshot().workspaces[0]
  assert.equal(row.name, name)
  assert.equal(row.rename, true)
  assert.equal(row.home.id, f.id)
  assert.deepEqual(f.pair.errors, [])
})

test("the workspace name route excludes sandbox changes and other PATCH operations", () => {
  assert.equal(remoteRoute("workspaces/garden", "PATCH"), true)
  assert.equal(remoteRoute("workspaces/garden", "PATCH", "sandbox"), false)
  for (const path of [
    "workspaces/",
    "workspaces/garden/",
    "workspaces/%2F",
    "workspaces/garden?flag",
    "workspaces/garden/panes"
  ])
    assert.equal(remoteRoute(path, "PATCH"), false)
  const valid = { name, hasCustomName: true }
  assert.equal(workspaceNameChange("PATCH", "workspaces/garden", valid), true)
  assert.equal(workspaceNameChange("PATCH", "sessions/garden", valid), false)
  assert.equal(workspaceNameChange("POST", "workspaces/garden", valid), false)
  for (const body of [
    { name },
    {},
    { ...valid, hasCustomName: false },
    { ...valid, sidebarOrder: {} },
    { ...valid, isArchived: true },
    ...["", " ", " abc", "abc\n", "a".repeat(257), "\udbbb", 8].map((text) => ({
      ...valid,
      name: text
    }))
  ]) {
    assert.equal(workspaceNameChange("PATCH", "workspaces/garden", body), false)
  }
})

test(
  "unrecognized peers, local rows and extra fields cannot use a connected name change",
  mac,
  async (t) => {
    const f = await office(t)
    const another = "839fad1e-5241-40c7-bb7c-2d39a05f2a3e"
    assert.deepEqual(await f.next("@peer:" + another + ":" + f.request()), rejected)
    for (const fields of [
      { id: "workspace" },
      { before: "Old name" },
      { name: "     " },
      { isArchived: true },
      { relay: another },
      { hasCustomName: false },
      { name: "a".repeat(257) }
    ]) {
      assert.deepEqual(await f.relay(f.request(fields)), rejected)
    }
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.local, [])
  }
)

test("the workspace and its chat are verified again after the machine check", mac, async (t) => {
  const f = await office(t)
  for (const change of [
    (nav, w) => {
      w.name = "A different title"
    },
    (nav, w) => {
      w.isArchived = true
    },
    (nav, w) => {
      w.createdAt = "2025-01-01T00:00:01Z"
    },
    (nav, w) => {
      w.mainSessionId = "second"
    },
    (nav, w) => {
      w.serverId = "other"
    },
    (nav, w) => {
      nav.workspaces.push({ ...w })
    },
    (nav, w) => {
      nav.projects.find((p) => p.id === w.projectId).createdAt = "2025-01-01T00:00:01Z"
    },
    (nav, w) => {
      nav.sessions.find((s) => s.id === w.mainSessionId).checkoutId = "foreign"
    },
    (nav) => {
      nav.eventCursor--
    }
  ]) {
    const fresh = structuredClone(f.nav)
    change(
      fresh,
      fresh.workspaces.find((w) => w.id === f.row.id)
    )
    f.data.snapshots.push(structuredClone(f.nav), fresh)
    assert.deepEqual(await f.relay(f.request()), rejected, change.toString())
    assert.equal(f.data.snapshots.length, 0)
    assert.equal(f.writes.length, 0)
  }
  assert.deepEqual(f.pair.errors, [])
})

test(
  "workspace rename checks receipt, persistence and account binding without repeating the write",
  mac,
  async (t) => {
    const f = await office(t)
    for (const value of [
      { status: 201, value: { ...f.workspace, name, hasCustomName: true } },
      { status: 200, value: { ...f.workspace, name, hasCustomName: false } },
      { status: 200, value: { ...f.workspace, id: "elsewhere", name, hasCustomName: true } },
      { status: 200, value: { ...f.workspace, name, hasCustomName: true } }
    ]) {
      let count = 0
      f.data.rename = () => {
        count++
        return value
      }
      assert.deepEqual(await f.relay(f.request()), rejected)
      assert.equal(count, 1)
      assert.notEqual(f.workspace.name, name)
    }
    f.data.rename = f.save
    f.account.userId = "changed"
    assert.deepEqual(await f.relay(f.request()), rejected)
    assert.equal(f.writes.length, 0)
    assert.deepEqual(await f.next("local-chat"), { route: "local-chat", ok: true })
    assert.deepEqual(f.local, ["local-chat"])
  }
)

test(
  "a lost remote receipt can be reconciled by a new explicit request without a second PATCH",
  mac,
  async (t) => {
    const f = await office(t)
    const route = f.request()
    f.data.rename = (...args) => {
      f.save(...args)
      return { status: 500, value: { error: "unconfirmed" } }
    }
    assert.deepEqual(await f.relay(route), rejected)
    assert.equal(f.writes.length, 1)
    assert.deepEqual(await f.relay(route), f.receipt)
    assert.equal(f.writes.length, 1)
    assert.deepEqual(f.local, [])
  }
)

test(
  "leaving and rejoining a machine keeps the name action tied to the original workspace",
  mac,
  async (t) => {
    const f = await office(t)
    const second = await f.join()
    assert.equal(second.machine_page.workspaces[0].rename, true)
    const original = f.workspace.createdAt
    f.workspace.createdAt = "2024-01-01T00:00:01Z"
    await assert.rejects(f.room.prepare(false), /Remote navigation changed/)
    assert.deepEqual(await f.relay(f.request()), rejected)
    f.workspace.createdAt = original
    const project = f.nav.projects.find((p) => p.id === f.workspace.projectId)
    const created = project.createdAt
    project.createdAt = "2024-01-01T00:00:01Z"
    const listing = await f.room.prepare(false)
    assert.notEqual(listing.visible[0].rename, true)
    listing.apply()
    assert.deepEqual(await f.relay(f.request()), rejected)
    project.createdAt = created
    const restored = await f.room.prepare(false)
    restored.apply()
    assert.equal(restored.visible[0].rename, true)
    assert.deepEqual(await f.relay(f.request()), f.receipt)
    assert.equal(f.writes.length, 1)
  }
)
