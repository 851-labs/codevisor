import assert from "node:assert/strict"
import { test } from "node:test"

import { createdAt } from "./delivery-fixture.mjs"
import { projectPanel } from "./project-panel.mjs"

const path = "/example/Sparrow"
const route = "@add-project"
const rejected = { route, ok: false }
const line = (request) => route + ":" + JSON.stringify(request)
const recent = { path, name: "Sparrow", sessionCount: 3, lastActivity: "yesterday" }
const register = (key, folder) => ({ op: "add", key, folder })

function project(id = "sparrow", folderPath = path) {
  return {
    id,
    createdAt,
    name: "Sparrow",
    origin: "codevisor",
    locations: [{ id: "place-" + id, projectId: id, serverId: "server", folderPath, createdAt }]
  }
}

function fixture({ live = true } = {}) {
  const nav = { eventCursor: 11, projects: [], sessions: [], workspaces: [], checkouts: [] }
  const f = {
    nav,
    reads: [],
    writes: [],
    info: { kind: "local", id: "server", machineId: "test" },
    folders: [recent],
    identity: [1n, 2n, 3n]
  }
  function get(key) {
    f.reads.push(key)
    if (key === "navigation") return structuredClone(nav)
    assert.equal(key, "projects/recommendations?limit=12")
    return f.folders
  }
  function post(key, body) {
    f.writes.push([key, body])
    if (f.fail) throw new Error("offline")
    nav.eventCursor++
    nav.projects.push(project())
    return project()
  }
  const panel = projectPanel({
    info: f.info,
    get,
    post: live ? post : undefined,
    inspect: (folder) => {
      if (![path, "/example/Other"].includes(folder)) throw new Error("Folder unavailable")
      return f.identity
    },
    install: ({ project: selected }) => ({ selected })
  })
  f.panel = panel
  f.send = (request) => panel(line(request))
  f.open = () => f.send({ op: "open" })
  return f
}

test("opening a read-only sheet does not inspect harness recommendations or authorize registration", async () => {
  const f = fixture({ live: false })
  const { key, folders } = await f.open()
  assert.deepEqual(folders, [])
  const selection = await f.send({ op: "choose", key, path })
  assert.equal(selection.ok, true)
  assert.deepEqual(selection.folders, [{ key: selection.chosen, name: "Sparrow", path }])
  assert.equal((await f.send(register(key, selection.chosen))).ok, false)
  assert.deepEqual([f.reads, f.writes], [[], []])
})

test("recommendations exclude registered, mislabeled, invalid and duplicate paths, with no harness data in the output", async () => {
  const f = fixture()
  f.nav.projects.push(project("other", "/example/Other"))
  f.folders.push(
    recent,
    { path: "/example/Other", name: "Other" },
    null,
    { path: "/missing", name: "missing" },
    { path, name: "Substitute" }
  )
  const { key, folders } = await f.open()
  assert.equal(folders.length, 1)
  assert.deepEqual(folders[0], { key: folders[0].key, name: "Sparrow", path })
  assert.notEqual(key, folders[0].key)
  assert.equal(f.writes.length, 0)
  assert.deepEqual(await f.send(register(key, folders[0].key)), {
    route,
    key,
    ok: true,
    project_page: { selected: "sparrow" }
  })
  assert.deepEqual(f.writes, [["projects", { folderPath: path }]])
})

test("a completed sheet cannot add the same folder twice after its project is removed", async () => {
  const f = fixture()
  const { key, folders } = await f.open()
  const add = register(key, folders[0].key)
  assert.equal((await f.send(add)).ok, true)
  f.nav.eventCursor++
  f.nav.projects = []
  assert.equal((await f.send(add)).ok, false)
  assert.equal(f.writes.length, 1)
  assert.equal((await f.send({ op: "close", key })).ok, true)
})

test("a manual selection remains available if the recent list is unavailable", async () => {
  const f = fixture()
  f.folders = { invalid: true }
  const sheet = await f.open()
  assert.equal(sheet.reason, "recent")
  assert.deepEqual(sheet.folders, [])
  const pick = await f.send({ key: sheet.key, op: "choose", path })
  assert.equal(pick.folders[0].key, pick.chosen)
  assert.equal(f.writes.length, 0)
})

test("a chooser can only submit an issued token, and a later selection revokes the old token", async () => {
  const f = fixture()
  const { key, folders } = await f.open()
  const first = folders[0].key
  for (const raw of [
    "",
    "@add-project",
    "@add-project:{}",
    "@add-project:null",
    "@add-project:{",
    line({ op: "open", field: true })
  ])
    assert.deepEqual(await f.panel(raw), rejected)
  for (const request of [
    { op: "add", key, path },
    { ...register(key, first), path },
    register(key, path),
    register(first, key),
    register(key, null),
    { op: "choose", key, path: "/nonlocal" }
  ])
    assert.equal((await f.send(request)).ok, false)
  const pick = await f.send({ op: "choose", key, path })
  assert.notEqual(pick.chosen, first)
  assert.equal((await f.send(register(key, first))).ok, false)
  assert.equal((await f.send({ op: "close", key })).ok, true)
  assert.equal((await f.send(register(key, pick.chosen))).ok, false)
  assert.equal(f.writes.length, 0)
})

test("intervening folder replacement, stale sheets and overlapping opens do not register", async () => {
  const f = fixture()
  const pending = f.open()
  assert.deepEqual(await f.open(), rejected)
  const sheet = await pending
  const old = register(sheet.key, sheet.folders[0].key)
  f.identity = [2n, 3n, 4n]
  assert.equal((await f.send(old)).ok, false)
  await f.open()
  assert.equal((await f.send(old)).ok, false)
  assert.equal(f.writes.length, 0)
})

test("cancel and reopen after losing the receipt still checks the original attempt without reposting", async () => {
  const f = fixture()
  f.fail = true
  const original = await f.open()
  const first = register(original.key, original.folders[0].key)
  assert.equal((await f.send(first)).reason, "unconfirmed")
  assert.equal(
    (await f.send({ op: "choose", key: original.key, path: "/example/Other" })).ok,
    false
  )
  assert.equal((await f.send({ op: "close", key: original.key })).ok, true)
  const next = await f.open()
  const changed = register(next.key, next.folders[0].key)
  assert.equal((await f.send(changed)).reason, "unconfirmed")
  f.nav.eventCursor++
  f.nav.projects = [project()]
  assert.equal((await f.send(changed)).project_page.selected, "sparrow")
  assert.equal(f.writes.length, 1)
})
