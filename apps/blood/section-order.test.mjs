import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { sectionPanel } from "./section-panel.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = { id: "server", machineId: "machine" }
const first = "section:first"
const second = "section:second"
const rejected = { route: "@section", ok: false }
const timestamp = { wallMs: 1, counter: 0, deviceId: "device" }

function workspace(id, sidebarPosition = id) {
  return {
    id,
    sidebarPosition,
    serverId: info.id,
    projectId: "project",
    createdAt: "original",
    isArchived: false
  }
}

function members(ids, section) {
  return Array.from(ids, (id) => ({ key: "member:" + id, value: { section }, timestamp }))
}

function fixture(t) {
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-order-")))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const path = join(repo, "tmp", "blood", "profile", "workspace-sections.json")
  const navigation = {
    projects: [{ id: "project", name: "Project", createdAt: "initial" }],
    workspaces: Array.from("ABCDEFG", (id) => workspace(id))
  }
  const sections = {
    namespace: "workspace-sections",
    entries: [
      { key: first, value: { name: "First", position: "10" }, timestamp },
      { key: second, value: { name: "Second", position: "20" }, timestamp },
      ...members("ABC", "first"),
      ...members("DE", "second")
    ]
  }

  function read(route) {
    if (route !== "navigation") throw new Error("Unexpected read")
    return navigation
  }

  function open(get = read) {
    const view = projectNavigation(info, navigation)
    const panel = sectionPanel({ repo, info, navigation, view, sections, get })
    let revision = view.section_revision
    async function send(action, key, workspaceId, anchor) {
      const packet = { revision, action, key, workspace: workspaceId, anchor, title: "" }
      const reply = await panel.change("@section:" + JSON.stringify(packet))
      if (reply.ok) revision = reply.layout.revision
      return reply
    }
    return { ...panel, view, send }
  }

  return { open, path, navigation, sections }
}

function order(rows) {
  return [first, second, "list"].map((key) =>
    rows
      .filter((row) => row.section === key)
      .map((row) => row.id)
      .join("")
  )
}

test("a cross-section drag saves placement and membership in one private layout", async (t) => {
  const { open, path, sections } = fixture(t)
  const original = structuredClone(sections)
  const { send, view } = open()
  const moved = await send("after", second, "B", "D")
  assert.notEqual(moved.layout.revision, view.section_revision)
  assert.deepEqual(moved, {
    route: "@section",
    ok: true,
    key: second,
    layout: {
      revision: moved.layout.revision,
      sections: view.sections,
      rows: [
        { id: "A", section: first },
        { id: "C", section: first },
        { id: "D", section: second },
        { id: "B", section: second },
        { id: "E", section: second },
        { id: "F", section: "list" },
        { id: "G", section: "list" }
      ]
    }
  })
  assert.doesNotMatch(readFileSync(path, "utf8"), /"[A-G]"|server|machine|project|original/)
  const reloaded = open().view
  assert.equal(reloaded.section_revision, moved.layout.revision)
  assert.deepEqual(order(reloaded.workspaces), ["AC", "DBE", "FG"])
  assert.doesNotMatch(JSON.stringify(reloaded.workspaces), /[0-9a-f]{64}/)
  assert.deepEqual(await send("before", first, "A", "B"), rejected)
  assert.deepEqual(sections, original)
})

test("moves to either end of a section or the list use the latest layout", async (t) => {
  const { open } = fixture(t)
  const { send } = open()
  for (const [action, key, id, anchor, expected] of [
    ["before", first, "C", "A", ["CAB", "DE", "FG"]],
    ["after", "list", "A", "G", ["CB", "DE", "FGA"]],
    ["before", "list", "A", "F", ["CB", "DE", "AFG"]],
    ["after", second, "G", "D", ["CB", "DGE", "AF"]],
    ["before", first, "E", "B", ["CEB", "DG", "AF"]]
  ]) {
    const reply = await send(action, key, id, anchor)
    assert.equal(reply.key, key)
    assert.deepEqual(order(reply.layout.rows), expected)
  }

  const { workspaces } = open().view
  assert.deepEqual(order(workspaces), ["CEB", "DG", "AF"])
  assert.deepEqual(
    workspaces.filter((row) => row.heading).map((row) => [row.id, row.heading]),
    [
      ["C", "First"],
      ["D", "Second"],
      ["A", "Workspaces"]
    ]
  )
})

test("adjacent drops preserve revisions and same-section moves follow sync", async (t) => {
  const { open, path, sections } = fixture(t)
  const { send, view } = open()
  const initial = await send("before", first, "A", "B")
  assert.equal(initial.layout.revision, view.section_revision)
  assert.equal(existsSync(path), false)

  const moved = await send("after", first, "A", "C")
  assert.notEqual(moved.layout.revision, initial.layout.revision)
  assert.deepEqual(order(moved.layout.rows), ["BCA", "DE", "FG"])
  assert.deepEqual(await send("after", first, "A", "C"), moved)

  sections.entries.find((item) => item.key === "member:A").value.section = "second"
  assert.deepEqual(order(open().view.workspaces), ["BC", "ADE", "FG"])
})

test("live restoration finds an archived row's place after another drag", async (t) => {
  const { open, navigation } = fixture(t)
  const panel = open()
  await panel.send("after", first, "A", "C")
  const archived = navigation.workspaces[2]
  archived.isArchived = true
  panel.remove("C")
  assert.deepEqual(await panel.send("before", first, "A", "C"), rejected)
  const moved = await panel.send("after", first, "B", "A")
  assert.deepEqual(order(moved.layout.rows), ["AB", "DE", "FG"])

  archived.isArchived = false
  const { workspaces } = projectNavigation(info, navigation)
  const restored = panel.project(workspaces, navigation).workspaces
  assert.deepEqual(order(restored), ["CAB", "DE", "FG"])
  panel.register(restored[0], navigation)
  assert.deepEqual(order(open().view.workspaces), ["CAB", "DE", "FG"])
  assert.equal((await panel.send("after", first, "C", "B")).ok, true)
})

test("a transient navigation gap preserves the listed row and its rank", async (t) => {
  const { open, navigation } = fixture(t)
  const { send } = open()
  await send("after", first, "A", "C")
  const [missing] = navigation.workspaces.splice(2, 1)
  assert.deepEqual(await send("before", first, "A", "C"), rejected)
  const moved = await send("before", first, "B", "A")
  assert.deepEqual(order(moved.layout.rows), ["CBA", "DE", "FG"])
  navigation.workspaces.push(missing)
  assert.deepEqual(order(open().view.workspaces), ["CBA", "DE", "FG"])
})

test("new and replacement rows keep their default positions", async (t) => {
  const { open, navigation, sections } = fixture(t)
  const { send } = open()
  await send("after", first, "A", "C")
  sections.entries.push(...members("X", "first"))
  navigation.workspaces.push(workspace("X", "AB"))
  assert.deepEqual(order(open().view.workspaces), ["BXCA", "DE", "FG"])
  assert.deepEqual(await send("before", first, "A", "X"), rejected)
  navigation.workspaces[0].createdAt = "replacement"
  assert.deepEqual(order(open().view.workspaces), ["AXBC", "DE", "FG"])
})

test("an initially unverified row cannot acquire a saved rank during a drag", async (t) => {
  const { open, navigation } = fixture(t)
  const row = navigation.workspaces[2]
  delete row.createdAt
  const panel = open()
  row.createdAt = "available"
  assert.deepEqual(await panel.send("before", first, "C", "A"), rejected)
  const moved = await panel.send("before", first, "B", "A")
  assert.deepEqual(order(moved.layout.rows), ["BAC", "DE", "FG"])
  row.sidebarPosition = "0"
  assert.deepEqual(order(open().view.workspaces), ["CBA", "DE", "FG"])
})

test("reordering headings retains the position of an absent section", async (t) => {
  const { open, sections } = fixture(t)
  const key = "section:third"
  const third = { key, value: { name: "Third", position: "30" }, timestamp }
  sections.entries.push(third)
  await open().send("after", first, "", key)
  sections.entries.pop()
  await open().send("after", second, "", first)
  sections.entries.push(third)
  assert.deepEqual(
    open().view.sections.map((section) => section.key),
    [key, first, second]
  )
})

test("a new arrival stays between its neighbors when an ordered row moves out", async (t) => {
  const { open, navigation, sections } = fixture(t)
  const panel = open()
  await panel.send("after", first, "A", "C")
  const arrival = workspace("X", "AB")
  navigation.workspaces.push(arrival)
  sections.entries.push(...members("X", "first"))
  panel.register(arrival, navigation)

  const moved = await panel.send("before", second, "A", "E")
  assert.deepEqual(order(moved.layout.rows), ["BXC", "DAE", "FG"])
  assert.deepEqual(order(open().view.workspaces), ["BXC", "DAE", "FG"])
})

test("menu assignments and deletion preserve unrelated drag order", async (t) => {
  const { open } = fixture(t)
  const { send } = open()
  await send("after", first, "A", "C")
  await send("before", "list", "G", "F")
  const assigned = await send("assign", second, "B", "")
  assert.deepEqual(order(assigned.layout.rows), ["CA", "BDE", "GF"])
  const deleted = await send("delete", first, "", "")
  assert.deepEqual(order(deleted.layout.rows), ["", "BDE", "ACGF"])
  assert.deepEqual(order(open().view.workspaces), ["", "BDE", "ACGF"])
  assert.deepEqual(await send("before", first, "B", "C"), rejected)
})

test("both drag identities must remain unique, eligible and unchanged", async (t) => {
  const { open, navigation, path } = fixture(t)
  const panel = open()
  const original = structuredClone(navigation)
  for (const index of [0, 3]) {
    for (const replace of [
      (row) => {
        row.createdAt = "replacement"
        panel.register(row, navigation)
      },
      (row) => {
        row.isArchived = true
      },
      (row) => {
        row.serverId = "other"
      },
      (row) => navigation.workspaces.push({ ...row, id: row.id.toLowerCase() }),
      () => navigation.workspaces.splice(index, 1)
    ]) {
      replace(navigation.workspaces[index])
      assert.deepEqual(await panel.send("before", second, "A", "D"), rejected)
      Object.assign(navigation, structuredClone(original))
    }
  }
  navigation.projects[0].createdAt = "other"
  assert.deepEqual(await panel.send("before", second, "A", "D"), rejected)
  assert.equal(existsSync(path), false)
})

test("concurrent edits reject both pending moves and stale no-ops", async (t) => {
  const { open, navigation } = fixture(t)
  const gate = Promise.withResolvers()
  const pending = open(() => gate.promise)
  const move = pending.send("after", second, "A", "E")
  assert.deepEqual(await pending.send("before", "list", "G", "F"), rejected)
  const latest = await open().send("before", first, "C", "A")
  gate.resolve(navigation)
  assert.deepEqual(await move, rejected)
  assert.deepEqual(await pending.send("before", first, "A", "B"), rejected)
  const { view } = open()
  assert.equal(view.section_revision, latest.layout.revision)
  assert.deepEqual(order(view.workspaces), ["CAB", "DE", "FG"])
})

test("replacing the anchor while verification is pending invalidates the drag", async (t) => {
  const { open, navigation, path } = fixture(t)
  const gate = Promise.withResolvers()
  const panel = open(() => gate.promise)
  const move = panel.send("after", second, "A", "D")
  panel.remove("D")
  navigation.workspaces[3].createdAt = "replacement"
  panel.register(navigation.workspaces[3], navigation)
  gate.resolve(navigation)
  assert.deepEqual(await move, rejected)
  assert.equal(existsSync(path), false)
})

test("unverified workspace slots remain fixed between ranked neighbors across successive edits", async (t) => {
  const { navigation, open } = fixture(t)
  delete navigation.workspaces[1].createdAt
  const { send } = open()
  const firstMove = await send("before", first, "C", "A")
  assert.deepEqual(firstMove.layout.rows.slice(0, 3), [
    { id: "C", section: first },
    { id: "B", section: first, fixed: true },
    { id: "A", section: first }
  ])
  const secondMove = await send("after", first, "C", "A")
  assert.deepEqual(order(secondMove.layout.rows), ["ABC", "DE", "FG"])
  assert.deepEqual(order(open().view.workspaces), ["ABC", "DE", "FG"])
})
