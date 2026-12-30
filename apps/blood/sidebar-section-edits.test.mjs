import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeSyncEntries } from "../../packages/sync/src/entries.ts"
import { workspaceSections } from "./sections.mjs"
import { sectionEdits } from "./sidebar-section-edits.mjs"

const a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
const b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
const c = "cccccccc-cccc-cccc-cccc-cccccccccccc"
const first = "section:" + a
const second = "section:" + b
const third = "section:" + c
const workspace = "dddddddd-dddd-dddd-dddd-dddddddddddd"
const anchor = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
const hidden = "ffffffff-ffff-ffff-ffff-ffffffffffff"
const epoch = "ffffffffffff"

function document(...items) {
  const entries = items.map((item, counter) => ({
    ...item,
    timestamp: { wallMs: 1, counter, deviceId: "mac" }
  }))
  return { namespace: "workspace-sections", entries }
}

function request(action, key, options = {}) {
  return { action, key, workspace: "", title: "", anchor: "", ...options }
}

function section(key, name, position) {
  return { key, value: { name, position } }
}

function member(id, sectionId) {
  return { key: "member:" + id, value: { section: sectionId } }
}

function removed(key) {
  return { key, value: null, deleted: true }
}

function project(source, edits, rows = []) {
  const incoming = edits.map((item, counter) => ({
    ...item,
    timestamp: { wallMs: 2, counter, deviceId: "blood" }
  }))
  const { merged } = mergeSyncEntries(source.entries, incoming)
  return workspaceSections(rows, { namespace: source.namespace, entries: merged })
}

function layout(...members) {
  return document(
    section(third, "C", epoch + "c"),
    section(first, "A", epoch + "4"),
    section(second, "B", epoch + "8"),
    ...members
  )
}

test("the first section has a Swift UUID key and native initial midpoint", () => {
  const { key, edits } = sectionEdits(document(), request("create", "", { title: "Focus" }))
  assert.match(key, /^section:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(edits, [
    section(key, "Focus", epoch + "88" + key.slice(8).replaceAll("-", "") + "8")
  ])
})

test("create appends in position order and can move a workspace with it", () => {
  const source = layout(member(workspace, b))
  const original = structuredClone(source)
  const { key, edits } = sectionEdits(source, request("create", "", { workspace, title: "New" }))
  const id = key.slice(8)
  assert.deepEqual(edits, [
    section(key, "New", epoch + "e8" + id.replaceAll("-", "") + "8"),
    member(workspace, id)
  ])
  const result = project(source, edits, [{ id: workspace }])
  assert.deepEqual(
    result.sections.map((row) => row.key),
    [first, second, third, key]
  )
  assert.equal(result.workspaces[0].section, key)
  assert.deepEqual(source, original)
})

test("rename retains position and unknown fields without mutating its input", () => {
  const value = Object.freeze({ name: "Old", position: epoch + "8", color: "blue" })
  const source = document({ key: first, value })
  assert.deepEqual(sectionEdits(source, request("rename", first, { title: "New" })), {
    key: first,
    edits: [{ key: first, value: { ...value, name: "New" } }]
  })
  assert.deepEqual(sectionEdits(source, request("rename", first, { title: "Old" })), {
    key: first,
    edits: []
  })
})

test("delete tombstones all live members including unseen workspaces before the section", () => {
  const source = layout(member(workspace, a.toUpperCase()), member(anchor, b), member(hidden, a), {
    ...member(c, a),
    deleted: true
  })
  const result = sectionEdits(source, request("delete", first))
  assert.deepEqual(result, {
    key: first,
    edits: [removed("member:" + workspace), removed("member:" + hidden), removed(first)]
  })
  const rows = project(source, result.edits, [{ id: workspace }, { id: anchor }])
  assert.deepEqual(
    rows.workspaces.map((row) => row.section),
    [second, "list"]
  )
})

test("moves compute one native midpoint after removing the moving section", () => {
  for (const [action, key, target, digit, expected] of [
    ["up", second, "", "2", [second, first, third]],
    ["down", second, "", "e", [first, third, second]],
    ["before", third, second, "6", [first, third, second]],
    ["after", first, second, "a", [second, first, third]],
    ["before", third, first, "2", [third, first, second]],
    ["after", first, third, "e", [second, third, first]]
  ]) {
    const source = layout()
    const result = sectionEdits(source, request(action, key, { anchor: target }))
    const position = epoch + digit + "8" + key.slice(8).replaceAll("-", "") + "8"
    const name = source.entries.find((item) => item.key === key).value.name
    assert.deepEqual(result, { key, edits: [section(key, name, position)] })
    assert.deepEqual(
      project(source, result.edits).sections.map((item) => item.key),
      expected
    )
  }
})

test("adjacent drops are unchanged even when a fresh midpoint would differ", () => {
  for (const [action, key] of [
    ["before", first],
    ["after", third]
  ]) {
    assert.deepEqual(sectionEdits(layout(), request(action, key, { anchor: second })), {
      key,
      edits: []
    })
  }
})

test("assign canonicalizes workspace IDs, preserves extra fields and revives tombstones", () => {
  const source = layout({ key: "member:" + workspace, value: { section: a, color: "red" } })
  const move = request("assign", second, { workspace: workspace.toUpperCase() })
  assert.deepEqual(sectionEdits(source, move), {
    key: second,
    edits: [{ key: "member:" + workspace, value: { section: b, color: "red" } }]
  })
  const deleted = layout({ ...member(workspace, a), deleted: true })
  assert.deepEqual(sectionEdits(deleted, move), { key: second, edits: [member(workspace, b)] })
  const same = layout(member(workspace, b.toUpperCase()))
  assert.deepEqual(sectionEdits(same, move), { key: second, edits: [] })
})

test("ungroup removes only effective memberships, leaving orphan references alone", () => {
  const move = request("assign", "list", { workspace })
  assert.deepEqual(sectionEdits(layout(member(workspace, a)), move), {
    key: "list",
    edits: [removed("member:" + workspace)]
  })
  for (const source of [
    layout(),
    layout(member(workspace, hidden)),
    layout(removed("member:" + workspace))
  ]) {
    assert.deepEqual(sectionEdits(source, move), { key: "list", edits: [] })
  }
})

test("workspace drops only change membership and verify the anchor's current group", () => {
  for (const action of ["before", "after"]) {
    const move = request(action, second, { workspace, anchor })
    const source = layout(member(workspace, a), member(anchor, b))
    assert.deepEqual(sectionEdits(source, move), { key: second, edits: [member(workspace, b)] })
    const same = layout(member(workspace, b.toUpperCase()), member(anchor, b))
    assert.deepEqual(sectionEdits(same, move), { key: second, edits: [] })
    assert.throws(() => sectionEdits(source, { ...move, key: "list" }))
    assert.throws(() => sectionEdits(layout(), move))
    const list = layout(member(workspace, a))
    assert.deepEqual(sectionEdits(list, { ...move, key: "list" }), {
      key: "list",
      edits: [removed("member:" + workspace)]
    })
  }
})

test("rejects foreign, ambiguous or unsupported records before changing anything", () => {
  const change = request("delete", first)
  for (const source of [
    { ...layout(), namespace: "bot-sections" },
    layout(section(first, "Duplicate", epoch + "7")),
    layout(removed("section:" + a.toUpperCase())),
    layout(removed("foreign:" + b)),
    layout(member(workspace, a), member(workspace.toUpperCase(), b)),
    layout(member("legacy", a)),
    layout(member(workspace, "legacy")),
    layout({ key: "member:" + workspace, value: null }),
    layout(section("section:local-" + hidden, "Private", epoch + "1")),
    layout(section("section:" + hidden, " ", epoch + "1"))
  ]) {
    assert.throws(() => sectionEdits(source, change))
  }
})

test("rejects stale targets, invalid actions, names, anchors and unsupported workspace IDs", () => {
  const source = layout(removed("section:" + hidden))
  for (const change of [
    request("delete", "list"),
    request("delete", "section:" + hidden),
    request("rename", first, { title: " " }),
    request("rename", first, { title: "x\ny" }),
    request("create", "", { title: "x".repeat(129) }),
    request("create", "", { title: "New", workspace: "workspace" }),
    request("assign", "section:" + hidden, { workspace }),
    request("assign", first, { workspace: "legacy" }),
    request("assign", first),
    request("up", first),
    request("down", third),
    request("before", second, { anchor: second }),
    request("after", third, { anchor: "list" }),
    request("before", "list", { workspace, anchor: workspace.toUpperCase() }),
    request("after", "list", { workspace, anchor: "legacy" }),
    request("unknown", first)
  ]) {
    assert.throws(() => sectionEdits(source, change))
  }
})

test("equal positions use UUID order and reject insertion into a zero-width gap", () => {
  const source = document(
    section(second, "B", epoch + "4"),
    section(first, "A", epoch + "4"),
    section(third, "C", epoch + "c")
  )
  const { edits } = sectionEdits(source, request("up", second))
  assert.deepEqual(
    project(source, edits).sections.map((row) => row.key),
    [second, first, third]
  )
  assert.throws(() => sectionEdits(source, request("after", third, { anchor: first })))
})

test("positions must fit Swift and the Blood projection before and after edits", () => {
  for (const position of ["10", epoch + "0", epoch + "F", "f".repeat(257), "f".repeat(256)]) {
    const source = document(section(first, "A", position))
    assert.throws(() => sectionEdits(source, request("create", "", { title: "New" })))
  }
})

test("creation stops at the sidebar limit and truncated layouts cannot be reordered", () => {
  const items = Array.from({ length: 129 }, (_, index) => {
    const key = "section:00000000-0000-0000-0000-" + String(index).padStart(12, "0")
    return section(key, "Group", epoch + "8")
  })
  const full = document(...items.slice(0, 128))
  assert.throws(() => sectionEdits(full, request("create", "", { title: "New" })))
  assert.throws(() => sectionEdits(document(...items), request("down", items[0].key)))
})
