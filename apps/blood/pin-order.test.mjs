import assert from "node:assert/strict"
import { hash } from "node:crypto"
import { test } from "node:test"

import { generalDefaults } from "./general-preferences.mjs"
import { sectionPreferences } from "./section-preferences.mjs"
import { prepareSidebar } from "./sidebar.mjs"
import { workspacePins } from "./workspace-pins.mjs"
import { projectNavigation, workspaceKeys } from "./workspaces.mjs"

const info = { id: "server", machineId: "machine", name: "Local" }
const scope = hash("sha256", JSON.stringify([info.id, info.machineId]))
const first = "section:first"
const second = "section:second"
const failed = { route: "@pin", ok: false }
const pinFile = "workspace-pins"
const sectionFile = "workspace-sections"

function profiles() {
  const files = new Map()
  const writes = []
  const failures = new Map()
  function repo(name) {
    return () => {
      const original = files.get(name)
      const profile = structuredClone(original ?? {})
      function save() {
        if (files.get(name) !== original) throw new Error("Profile changed")
        writes.push(name)
        failures.get(name)?.("before")
        files.set(name, structuredClone(profile))
        failures.get(name)?.("after")
      }
      return { profile, save }
    }
  }
  return { repo, files, writes, failures }
}

function fixture(ids = ["a", "b"]) {
  const storage = profiles()
  const { repo } = storage
  const navigation = {
    projects: [{ id: "p", name: "Test", createdAt: "2024-01-01T00:00:00Z" }],
    workspaces: Array.from("abcde", (id) => ({
      id,
      serverId: info.id,
      projectId: "p",
      name: id,
      isArchived: false,
      createdAt: "2024-01-02T00:00:00Z",
      sidebarPosition: id
    }))
  }
  const timestamp = { wallMs: 1, counter: 0, deviceId: "device" }
  const preferences = {
    namespace: "client-preferences",
    entries: [{ key: "sidebar.pinnedWorkspaces", value: ids }]
  }
  const sections = {
    namespace: "workspace-sections",
    entries: [
      { key: first, value: { name: "First", position: "10" }, timestamp },
      { key: second, value: { name: "Second", position: "20" }, timestamp },
      { key: "member:a", value: { section: "first" }, timestamp },
      { key: "member:b", value: { section: "second" }, timestamp }
    ]
  }
  const keys = workspaceKeys(info, navigation, navigation.workspaces)
  const store = workspacePins(repo)
  const groups = sectionPreferences(repo, scope)

  function read(route) {
    assert.equal(route, "navigation")
    return navigation
  }

  function open(get = read, connection = "interactive") {
    const view = projectNavigation(info, navigation)
    view.connection = connection
    const context = { repo, info, navigation, view, get }
    const { pins } = prepareSidebar(context, { preferences, sections })
    let prefs = groups.load()
    const publish = (next) => {
      prefs = next
    }
    const pinContext = () => ({ prefs, sections, store: groups, publish })
    const change = (line, getSections = pinContext) => pins.change(line, getSections)
    const send = (request) => change("@pin:" + JSON.stringify(request))
    function drop(id, key, action, anchor = "") {
      return send({ id, pinned: key === "pinned", action, key, anchor, revision: prefs.revision })
    }
    return { ...pins, view, change, send, drop, pinContext }
  }
  return { ...storage, navigation, preferences, sections, store, groups, keys, open }
}

function confirmed(key, enabled, pinned) {
  return { route: "@pin", ok: true, key, enabled, pinned }
}

test("drops confirm the exact new order, persist across relaunch and leave inherited membership alone", async () => {
  const { open, writes, store, preferences, sections } = fixture(["B", "A", "missing", "a"])
  const original = structuredClone({ preferences, sections })
  const { view, drop, current, send } = open()
  assert.deepEqual(await drop("b", "pinned", "before", "a"), confirmed("b", true, ["b", "a"]))
  assert.deepEqual(current(), ["b", "a"])
  assert.deepEqual(open().view.pinned, ["b", "a"])
  assert.deepEqual(store.load(), [])
  assert.deepEqual(await drop("c", "pinned", "after", "b"), confirmed("c", true, ["b", "c", "a"]))
  assert.deepEqual((await drop("e", "pinned", "assign")).pinned, ["b", "c", "a", "e"])
  assert.deepEqual((await drop("b", "pinned", "after", "e")).pinned, ["c", "a", "e", "b"])
  assert.deepEqual(open().view.pinned, ["c", "a", "e", "b"])
  assert.deepEqual(await send({ id: "b", pinned: false }), confirmed("b", false, ["c", "a", "e"]))
  assert.deepEqual(open().view.pinned, ["c", "a", "e"])
  assert.deepEqual(view.pinned, ["a", "b"])
  assert.deepEqual({ preferences, sections }, original)
  assert.deepEqual(writes, Array(5).fill(pinFile))
})

test("unpinning places the workspace in a section or the list with one complete layout", async () => {
  for (const [key, anchor] of [
    [first, "a"],
    ["list", "c"]
  ]) {
    for (const action of ["before", "after", "assign"]) {
      const { open, groups } = fixture(["b", "e"])
      const { view, drop, pinContext } = open()
      const reply = await drop("b", key, action, action === "assign" ? "" : anchor)
      const firstBefore = key === first && action === "before"
      const listAfter = key === "list" && action === "after"
      let order = "abcde"
      if (firstBefore) order = "bacde"
      if (listAfter) order = "acbde"
      const rows = Array.from(order, (id) => ({ id, section: "list" }))
      rows.find((row) => row.id === "a").section = first
      rows.find((row) => row.id === "b").section = key
      const revision = groups.load().revision
      assert.notEqual(revision, view.section_revision)
      assert.deepEqual(reply, {
        ...confirmed("b", false, ["e"]),
        layout: { revision, sections: view.sections, rows }
      })
      assert.equal(pinContext().prefs.revision, revision)
      const reloaded = open().view
      assert.deepEqual(
        reloaded.workspaces.map(({ id, section }) => ({ id, section })),
        rows
      )
      assert.deepEqual(reloaded.pinned, ["e"])
      assert.deepEqual((await drop("b", "pinned", "before", "e")).pinned, ["b", "e"])
    }
  }
})

test("an adjacent unpin keeps the section revision, skips fixed slots and needs no section write", async () => {
  const { navigation, open, writes } = fixture(["c"])
  delete navigation.workspaces[3].createdAt
  const { view, drop } = open()
  const receipt = await drop("c", "list", "before", "e")
  assert.deepEqual(receipt, {
    ...confirmed("c", false, []),
    layout: {
      revision: view.section_revision,
      sections: view.sections,
      rows: [
        { id: "a", section: first },
        { id: "b", section: second },
        { id: "c", section: "list" },
        { id: "d", section: "list", fixed: true },
        { id: "e", section: "list" }
      ]
    }
  })
  assert.deepEqual(writes, [pinFile])
})

test("only exact toggle and drop requests can reach the pin profile", async () => {
  const { open, writes } = fixture()
  const { view, send, change } = open()
  const move = {
    id: "a",
    pinned: true,
    key: "pinned",
    action: "after",
    anchor: "b",
    revision: view.section_revision
  }
  for (const invalid of [
    { id: "missing" },
    { id: "A" },
    { id: "b" },
    { id: "" },
    { id: ["a"] },
    { action: "before" },
    { action: "assign" },
    { action: "up" },
    { action: undefined },
    { key: "list" },
    { key: "section:unknown", pinned: false, anchor: "c" },
    { key: "archived", pinned: false, action: "assign", anchor: "" },
    { key: first, pinned: false, anchor: "c" },
    { key: "list", pinned: false, anchor: "b" },
    { key: "list", pinned: false, id: "d", anchor: "c" },
    { pinned: "true" },
    { pinned: false },
    { pinned: undefined },
    { extra: "" },
    { revision: "" },
    { revision: 1 },
    { revision: "stale" },
    { revision: undefined },
    { action: "assign", anchor: "" },
    { anchor: "a" },
    { anchor: "c" },
    { anchor: "B" },
    { anchor: "missing" },
    { anchor: "" },
    { anchor: undefined },
    { anchor: null }
  ])
    assert.deepEqual(await send({ ...move, ...invalid }), failed)

  const duplicate = '@pin:{"ancho\\u0072":"c",' + JSON.stringify(move).slice(1)
  for (const line of [
    duplicate,
    '@pin:{"id":"b","id":"a","pinned":false}',
    "@pin:null",
    "@pin:[]",
    "@pin:" + " ".repeat(2048) + JSON.stringify(move)
  ])
    assert.deepEqual(await change(line), failed)
  assert.deepEqual(writes, [])
})

test("drops require a real pinned group, write access and an available section panel", async () => {
  const { open, writes } = fixture([])
  const panel = open()
  assert.deepEqual(await panel.drop("a", "pinned", "assign"), failed)
  const reader = open(undefined, "read-only")
  assert.deepEqual(await reader.send({ id: "b", pinned: true }), confirmed("b", true, ["b"]))
  assert.deepEqual(await reader.drop("b", "list", "assign"), failed)
  assert.deepEqual(await reader.drop("a", "pinned", "before", "b"), failed)

  const frame = open(null)
  assert.deepEqual(await frame.send({ id: "b", pinned: false }), failed)
  assert.deepEqual(await frame.drop("a", "pinned", "before", "b"), failed)
  const worktree = open()
  delete worktree.view.connection
  assert.deepEqual(
    await worktree.drop("a", "pinned", "before", "b"),
    confirmed("a", true, ["a", "b"])
  )
  assert.deepEqual(writes, [pinFile, pinFile])
})

test("moves cannot target ambiguous, missing, hidden or reassigned workspace owners", async () => {
  for (const index of [0, 1, 2]) {
    for (const replace of [
      (row) => {
        row.createdAt = "new"
      },
      (row) => {
        row.serverId = "different"
      },
      (row) => {
        row.isArchived = true
      },
      (row) => {
        row.deletedAt = "deleted"
      },
      (row, rows) => rows.push({ ...row }),
      (row, rows) => rows.push({ ...row, id: row.id.toUpperCase() }),
      (row, rows) => rows.splice(rows.indexOf(row), 1)
    ]) {
      const { open, navigation, writes } = fixture(["a", "b", "c"])
      const { drop } = open()
      replace(navigation.workspaces[index], navigation.workspaces)
      assert.deepEqual(await drop("b", "pinned", "before", "a"), failed)
      assert.deepEqual(writes, [])
    }
  }
})

test("the list cannot accept a pinned source against a fixed or grouped anchor", async () => {
  const { open, navigation, writes, files } = fixture()
  delete navigation.workspaces[2].createdAt
  const { view, drop } = open()
  assert.deepEqual(await drop("a", "list", "before", "c"), failed)
  view.grouping = "machine"
  assert.deepEqual(await drop("a", "list", "after", "d"), failed)
  view.grouping = "flat"
  files.set("general-preferences", { ...generalDefaults, sidebar_grouping: "project" })
  assert.deepEqual(await drop("a", "list", "after", "d"), failed)
  assert.deepEqual(writes, [])
  assert.equal((await drop("a", "list", "assign")).ok, true)
})

test("changes to the visible pin order, pin membership or section revision reject stale drops", async () => {
  for (const change of [
    (other) => other.drop("a", "pinned", "after", "b"),
    (other) => other.send({ id: "c", pinned: true }),
    (other) => other.send({ id: "b", pinned: false }),
    (other) => other.drop("b", first, "assign")
  ]) {
    const { open, files, writes } = fixture()
    const stale = open()
    assert.equal((await change(open())).ok, true)
    const previous = structuredClone({ files, writes })
    assert.deepEqual(await stale.drop("a", "pinned", "after", "b"), failed)
    assert.deepEqual({ files, writes }, previous)
  }
})

test("a change in registration or permission while navigation is pending cancels the drop", async () => {
  for (const reason of ["permission", "membership", "replacement"]) {
    const { open, navigation, writes } = fixture()
    const gate = Promise.withResolvers()
    const panel = open(() => gate.promise)
    const pending = panel.drop("b", "pinned", "before", "a")
    assert.deepEqual(await panel.send({ id: "b", pinned: false }), failed)
    if (reason === "permission") panel.view.connection = "read-only"
    if (reason === "membership") panel.remove("d")
    if (reason === "replacement") {
      panel.remove("a")
      panel.register({ id: "a" }, navigation)
    }
    gate.resolve(navigation)
    assert.deepEqual(await pending, failed)
    assert.deepEqual(writes, [])
  }
})

test("saved but unlisted pins keep their slots, overrides and private data across moves", async () => {
  const { open, files, keys, navigation, preferences } = fixture(["a", "b"])
  const hidden = { key: keys.get("c"), pinned: true, note: "retain" }
  const other = { key: "f".repeat(64), pinned: true }
  const source = { key: keys.get("e"), pinned: false, custom: ["kept"] }
  files.set(pinFile, {
    pins: [source, hidden, other],
    order: [keys.get("a"), hidden.key, keys.get("b"), other.key],
    version: "private"
  })
  navigation.workspaces[2].isArchived = true
  const { drop, current, register, remove } = open()
  assert.deepEqual(await drop("c", "pinned", "before", "b"), failed)
  assert.deepEqual(await drop("b", "pinned", "before", "a"), confirmed("b", true, ["b", "a"]))
  assert.deepEqual(current(), ["b", "a"])
  assert.deepEqual((await drop("e", "pinned", "assign")).pinned, ["b", "a", "e"])
  const profile = files.get(pinFile)
  assert.deepEqual(profile.pins, [hidden, other, { ...source, pinned: true }])
  assert.equal(profile.version, "private")
  assert.doesNotMatch(JSON.stringify(profile), /"a"|"b"|"c"|"d"|"e"|Test|original/)
  navigation.workspaces[2].isArchived = false
  assert.deepEqual(await drop("a", "pinned", "after", "c"), failed)
  register({ id: "c" }, navigation)
  assert.deepEqual(current(), ["b", "c", "a", "e"])
  assert.deepEqual(open().view.pinned, current())
  remove("c")
  assert.deepEqual(current(), ["b", "a", "e"])
  preferences.entries[0].value = ["a"]
  assert.deepEqual(open().view.pinned, ["c", "a", "e"])
})

test("unpin preserves the exact order of unranked arrivals between ranked rows", async () => {
  for (const unpin of [
    (panel) => panel.drop("c", second, "assign"),
    (panel) => panel.send({ id: "c", pinned: false })
  ]) {
    const { open, preferences } = fixture(["a", "c"])
    await open().drop("c", "pinned", "before", "a")
    preferences.entries[0].value.push("b")
    const panel = open()
    assert.deepEqual(panel.view.pinned, ["c", "b", "a"])
    assert.deepEqual((await unpin(panel)).pinned, ["b", "a"])
    assert.deepEqual(open().view.pinned, ["b", "a"])
  }
})

test("a failed or uncertain write to either profile restores the previous pins and layout", async () => {
  for (const file of [pinFile, sectionFile]) {
    for (const timing of ["before", "after"]) {
      const { open, failures, files, writes } = fixture(["b"])
      const initial = open()
      assert.deepEqual((await initial.drop("e", "pinned", "before", "b")).pinned, ["e", "b"])
      const { view, drop, current, pinContext } = open()
      const previous = structuredClone(files.get(pinFile))
      writes.length = 0
      failures.set(file, (stage) => {
        if (stage !== timing) return
        failures.delete(file)
        throw new Error("Save failed")
      })
      assert.deepEqual(await drop("e", first, "before", "a"), failed)
      assert.equal(failures.size, 0)
      if (file === pinFile) assert.ok(!writes.includes(sectionFile))
      assert.deepEqual(files.get(pinFile), previous)
      assert.deepEqual(current(), view.pinned)
      assert.equal(pinContext().prefs.revision, view.section_revision)
      const reloaded = open().view
      assert.deepEqual(reloaded.pinned, view.pinned)
      assert.deepEqual(reloaded.workspaces, view.workspaces)
      assert.equal(reloaded.section_revision, view.section_revision)
      assert.equal((await drop("e", first, "before", "a")).ok, true)
    }
  }
})

test("a failed section save cannot roll back a newer pin profile", async () => {
  const { open, failures, files, keys } = fixture()
  const newer = { pins: [{ key: keys.get("d"), pinned: true }] }
  failures.set(sectionFile, () => {
    files.set(pinFile, newer)
    throw new Error("Section save failed")
  })
  assert.deepEqual(await open().drop("b", first, "assign"), failed)
  assert.deepEqual(files.get(pinFile), newer)
  assert.deepEqual(open().view.pinned, ["a", "b", "d"])
})

test("pins replaced during the section save invalidate the receipt and undo the placement", async () => {
  const { open, failures, files, keys } = fixture()
  const { view, drop, pinContext } = open()
  const newer = { pins: [{ key: keys.get("d"), pinned: true }] }
  failures.set(sectionFile, (stage) => {
    if (stage !== "after") return
    failures.delete(sectionFile)
    files.set(pinFile, newer)
  })
  assert.deepEqual(await drop("b", "list", "after", "c"), failed)
  assert.equal(pinContext().prefs.revision, view.section_revision)
  assert.deepEqual(open().view.workspaces, view.workspaces)
  assert.deepEqual(files.get(pinFile), newer)
})

test("a changed section membership cannot be carried into the receipt for another workspace", async () => {
  const { open, sections, writes } = fixture()
  const { drop } = open()
  sections.entries[2].value.section = "second"
  assert.deepEqual(await drop("b", "list", "after", "c"), failed)
  assert.deepEqual(writes, [])
})

test("a busy section panel cannot be bypassed during an extended change", async () => {
  const { open, navigation, writes } = fixture()
  const gate = Promise.withResolvers()
  const { change, view, pinContext } = open(() => gate.promise)
  const line =
    "@pin:" +
    JSON.stringify({
      id: "b",
      pinned: true,
      action: "before",
      key: "pinned",
      anchor: "a",
      revision: view.section_revision
    })
  assert.deepEqual(await change(line, null), failed)
  let current = pinContext()
  const pending = change(line, () => current)
  current = undefined
  gate.resolve(navigation)
  assert.deepEqual(await pending, failed)
  assert.deepEqual(writes, [])
})

test("a newer section profile blocks even a pins-only drop with unchanged pin membership", async () => {
  const { open, groups, writes, keys } = fixture()
  const { drop } = open()
  const latest = groups.save({
    ...groups.load(),
    members: [{ key: keys.get("b"), section: first }]
  })
  assert.deepEqual(await drop("b", "pinned", "before", "a"), failed)
  assert.deepEqual(writes, [sectionFile])
  assert.deepEqual(groups.load(), latest)
})

test("full-length workspace IDs fit in the extended request and keep their exact case", async () => {
  const id = "B".repeat(128)
  const anchor = "A".repeat(128)
  const { open, navigation } = fixture([anchor])
  navigation.workspaces[0].id = anchor
  navigation.workspaces[1].id = id
  const { drop } = open()
  assert.deepEqual(await drop(id, "pinned", "before", anchor), confirmed(id, true, [id, anchor]))
  assert.deepEqual(open().view.pinned, [id, anchor])
})

test("unpinning an unranked workspace preserves a full order for other installations", async () => {
  const { open, files } = fixture()
  const order = Array.from({ length: 512 }, (_, i) => i.toString(16).padStart(64, "0"))
  files.set(pinFile, { order })
  assert.deepEqual((await open().drop("b", "list", "assign")).pinned, ["a"])
  assert.deepEqual(files.get(pinFile).order, order)
})
