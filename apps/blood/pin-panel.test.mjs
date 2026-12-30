import assert from "node:assert/strict"
import { test } from "node:test"

import { pinPanel } from "./pin-panel.mjs"
import { projectNavigation } from "./workspaces.mjs"

function sample() {
  const info = { id: "s", machineId: "m" }
  const navigation = {
    projects: [{ id: "p", name: "Test", createdAt: "first" }],
    workspaces: ["a", "b", "c"].map((id) => ({
      id,
      serverId: "s",
      projectId: "p",
      isArchived: false,
      name: id.toUpperCase(),
      createdAt: "created",
      sidebarPosition: id
    }))
  }
  const preferences = {
    namespace: "client-preferences",
    entries: [
      { key: "other", value: ["c"] },
      { key: "sidebar.pinnedWorkspaces", value: ["B", "A", "missing", "a"] }
    ]
  }
  const records = new Map()
  const store = {
    load: () => Array.from(records, ([key, pinned]) => ({ key, pinned })),
    set({ key, pinned }) {
      records.set(key, pinned)
      return this.load()
    }
  }
  async function get(path) {
    assert.equal(path, "navigation")
    return navigation
  }
  function open(overrides = {}) {
    const view = projectNavigation(info, navigation)
    const controller = pinPanel({ info, navigation, view, preferences, store, get, ...overrides })
    return { ...controller, view }
  }
  return { info, navigation, preferences, records, store, open }
}

function request(id = "b", pinned = false) {
  return "@pin:" + JSON.stringify({ id, pinned })
}

test("Blood pin overrides survive relaunch without changing synced preferences or source order", async () => {
  const { open, preferences, records } = sample()
  const before = structuredClone(preferences)
  const { view, change } = open()
  assert.deepEqual(view.pinned, ["a", "b"])
  assert.deepEqual(await change(request()), {
    route: "@pin",
    ok: true,
    key: "b",
    enabled: false,
    pinned: ["a"]
  })
  assert.deepEqual((await change(request("c", true))).pinned, ["a", "c"])
  assert.deepEqual(view.pinned, ["a", "b"])
  const next = open({ get: undefined })
  assert.deepEqual(next.view.pinned, ["a", "c"])
  assert.deepEqual(
    next.view.workspaces.map((w) => w.id),
    ["a", "b", "c"]
  )
  assert.equal((await next.change(request("b", true))).ok, false)
  assert.deepEqual(preferences, before)
  assert.equal(records.size, 2)
  for (const key of records.keys()) assert.match(key, /^[0-9a-f]{64}$/)
})

test("pin changes are scoped to this installation, project and creation identity", async () => {
  const { open, navigation, info, preferences } = sample()
  preferences.entries = []
  assert.equal((await open().change(request("c", true))).ok, true)
  assert.deepEqual(open().view.pinned, ["c"])
  info.machineId = "second"
  assert.deepEqual(open().view.pinned, [])
  info.machineId = "m"
  navigation.projects[0].createdAt = "second"
  assert.deepEqual(open().view.pinned, [])
  navigation.projects[0].createdAt = "first"
  navigation.workspaces[2].createdAt = "second"
  assert.deepEqual(open().view.pinned, [])
})

test("pins never move bot homes, attached helpers or ambiguous rows", async () => {
  const { navigation, open } = sample()
  navigation.workspaces[0].mainSessionId = "chat"
  navigation.sessions = [{ id: "chat", createdByAgentMachineId: "s", createdByAgentId: "owner" }]
  navigation.workspaces.push({ ...navigation.workspaces[1], id: "B" })
  const { view, change } = open()
  assert.deepEqual(view.pinned, [])
  assert.equal((await change(request("a", true))).ok, false)
  navigation.sessions[0].isDetached = true
  assert.deepEqual(open().view.pinned, ["a"])
  navigation.projects[0].isBot = true
  assert.deepEqual(open().view.pinned, [])
})

test("changed or archived workspaces, stale projects and substituted servers reject the pending action", async () => {
  for (const replace of [
    (n) => {
      n.workspaces[1].createdAt = "new"
    },
    (n) => {
      n.workspaces[1].serverId = "other"
    },
    (n) => {
      n.workspaces[1].isArchived = true
    },
    (n) => {
      n.workspaces.push({ ...n.workspaces[1] })
    },
    (n) => {
      n.projects[0].createdAt = "new"
    },
    (n) => {
      n.projects[0].isBot = true
    }
  ]) {
    const { open, navigation, records } = sample()
    const { change } = open()
    replace(navigation)
    assert.deepEqual(await change(request()), { route: "@pin", ok: false })
    assert.equal(records.size, 0)
  }
})

test("a second change is refused during verification and malformed changes cannot use an unlisted ID", async () => {
  const { navigation, open, records } = sample()
  const pending = Promise.withResolvers()
  const { change } = open({ get: () => pending.promise })
  for (const invalid of [
    "@pin:",
    "@other:{}",
    request("missing"),
    request("a", 1),
    '@pin:{"id":"b","pinned":true,"path":""}'
  ]) {
    assert.equal((await change(invalid)).ok, false)
  }
  const first = change(request())
  assert.equal((await change(request("a"))).ok, false)
  assert.equal(records.size, 0)
  pending.resolve(navigation)
  assert.equal((await first).ok, true)
})

test("malformed preferences and a broken local profile leave the rest of navigation usable", async () => {
  const { open, preferences, store } = sample()
  preferences.entries.push({ ...preferences.entries[1] })
  store.load = store.set = () => {
    throw new Error("unavailable")
  }
  const { view, change } = open()
  assert.equal(view.pin_error, true)
  assert.deepEqual(view.pinned, [])
  assert.equal(view.workspaces.length, 3)
  assert.equal((await change(request("a", true))).ok, false)
})

test("newly registered workspaces join the existing order and do not replace prior identities", async () => {
  const { navigation, open } = sample()
  const { register, change } = open()
  const row = { ...navigation.workspaces[0], id: "z", sidebarPosition: "ab" }
  navigation.workspaces.push(row)
  assert.equal((await change(request("z", true))).ok, false)
  const entry = { id: "z" }
  register(entry, navigation)
  assert.equal(entry.pinnable, true)
  assert.deepEqual((await change(request("z", true))).pinned, ["a", "z", "b"])
  row.createdAt = "new"
  register(entry, navigation)
  assert.equal((await change(request("z"))).ok, false)
})

test("restored inherited pins resume their navigation rank before another change", () => {
  const { navigation, open } = sample()
  const { register, current, remove } = open()
  remove("a")
  assert.deepEqual(current(), ["b"])
  register({ id: "a" }, navigation)
  assert.deepEqual(current(), ["a", "b"])
})
