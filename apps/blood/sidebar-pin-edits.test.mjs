import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeSyncEntries } from "../../packages/sync/src/entries.ts"
import { pinRequest } from "./pin-order.mjs"
import { pinEdits, syncedPins } from "./sidebar-pin-edits.mjs"

const key = "sidebar.pinnedWorkspaces"
const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const c = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const first = a.toUpperCase()
const second = b.toUpperCase()
const third = c.toUpperCase()
const ids = Object.freeze([a, second, c])
const remote = "dddddddd-DDDD-4ddd-8DDD-dddddddddddd"
const other = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
const last = "FFFFFFFF-FFFF-4FFF-8FFF-FFFFFFFFFFFF"
const section = "section:12345678-aaaa-4111-8000-0123456789ab"
const stamp = { wallMs: 0, counter: 0, deviceId: "mac" }

function document(...items) {
  const entries = items.map((item) => ({ timestamp: stamp, ...item }))
  return { namespace: "client-preferences", entries }
}

function pins(...value) {
  return document({ key, value })
}

function request(fields) {
  return Object.freeze(pinRequest("@pin:" + JSON.stringify(fields)))
}

function drop(id, target, action = "assign", anchor = "") {
  return request({
    id,
    pinned: target === "pinned",
    action,
    key: target,
    anchor,
    revision: "shared-test"
  })
}

test("Swift filters pinned membership in workspace order and preserves each visible ID", () => {
  const source = document(
    { key: "sidebar.grouping", value: "machine" },
    { key, value: [remote, third, other, b, first, last], deleted: false },
    { key: "sidebar.projectOrder", value: [first, second, third] }
  )
  assert.deepEqual(syncedPins(source, ids), [a, second, c])
  assert.deepEqual(syncedPins(source, [second, a]), [second, a])
  assert.deepEqual(syncedPins(source, []), [])
})

test("missing and deleted preferences start empty and a first menu pin writes one Swift UUID", () => {
  for (const source of [
    document(),
    document({ key, deleted: true, value: null }),
    document({ key, deleted: true, value: [remote, third] })
  ]) {
    assert.deepEqual(syncedPins(source, ids), [])
    assert.deepEqual(pinEdits(source, ids, request({ id: a, pinned: true })), {
      pinned: [a],
      edits: [{ key, value: [first] }]
    })
  }
})

test("menu toggles only append or remove pins and leave section membership to the caller", () => {
  const source = pins(remote, b, other, first, last)
  const original = structuredClone(source)
  assert.deepEqual(pinEdits(source, ids, request({ id: third, pinned: true })), {
    pinned: [a, second, c],
    edits: [{ key, value: [remote, b, other, first, last, third] }]
  })
  assert.deepEqual(pinEdits(source, ids, request({ id: b, pinned: false })), {
    pinned: [a],
    edits: [{ key, value: [remote, other, first, last] }]
  })
  assert.deepEqual(source, original)
  assert.deepEqual(pinEdits(pins(first), ids, { id: a, pinned: false }), {
    pinned: [],
    edits: [{ key, value: [] }]
  })
})

test("an already satisfied toggle or adjacent drop does not rewrite the preference", () => {
  const source = pins(b, remote, a)
  for (const change of [
    { id: second, pinned: true },
    { id: c, pinned: false },
    drop(a, "pinned", "before", second),
    drop(second, "pinned", "after", a)
  ]) {
    assert.deepEqual(pinEdits(source, ids, change), { pinned: [a, second], edits: [] })
  }
})

test("removing the last local pin keeps the other machine's ordered pins after sync", () => {
  const source = pins(other, first, remote)
  const change = { id: a, pinned: false }
  const { edits } = pinEdits(source, ids, change)
  assert.deepEqual(edits, [{ key, value: [other, remote] }])

  const incoming = { ...edits[0], timestamp: { ...stamp, counter: 1 } }
  const { merged } = mergeSyncEntries(source.entries, [incoming])
  const saved = { namespace: source.namespace, entries: merged }
  const elsewhere = [remote.toLowerCase(), other.toUpperCase()]
  assert.deepEqual(syncedPins(saved, elsewhere), elsewhere)
  assert.deepEqual(pinEdits(saved, ids, change), { pinned: [], edits: [] })
})

test("reorders change only workspace positions and leave membership untouched", () => {
  const source = pins(remote, b, other, third, first, last)
  const original = structuredClone(source)
  assert.deepEqual(pinEdits(source, ids, drop(third, "pinned", "before", b)), {
    pinned: [a, c, second],
    edits: []
  })
  assert.deepEqual(pinEdits(source, ids, drop(first, "pinned", "after", c)), {
    pinned: [second, c, a],
    edits: []
  })
  assert.deepEqual(source, original)
})

test("a drop into pins records membership separately from the requested visual position", () => {
  const source = pins(remote, second, other, first, last)
  const edits = [{ key, value: [remote, second, other, first, last, third] }]
  assert.deepEqual(pinEdits(source, ids, drop(c, "pinned", "before", b)), {
    pinned: [a, c, second],
    edits
  })
  assert.deepEqual(pinEdits(source, ids, drop(c, "pinned")), {
    pinned: [a, second, c],
    edits
  })
})

test("dropping out to a list or section removes exactly the source pin", () => {
  const source = pins(remote, second, other, a, last)
  for (const move of [drop(a, section), drop(first, "list", "before", third)]) {
    assert.deepEqual(pinEdits(source, ids, move), {
      pinned: [second],
      edits: [{ key, value: [remote, second, other, last] }]
    })
  }
})

function rejected(source, active = ids) {
  assert.throws(() => syncedPins(source, active))
  assert.throws(() => pinEdits(source, active, { id: a, pinned: true }))
}

test("invalid documents or duplicate keys cannot be mistaken for missing pins", () => {
  const live = { key, value: [first] }
  const unrelated = { key: "sidebar.grouping", value: "project" }
  for (const source of [
    null,
    { ...document(), namespace: "workspace-sections" },
    { ...document(), entries: {} },
    { ...document(), entries: Array(1) },
    { ...document(), entries: [null] },
    document(live, { key, value: null, deleted: true }),
    document(live, unrelated, unrelated),
    document(live, { key: "", value: [] }),
    document(live, { key: "bad\nkey", value: [] }),
    document({ key }),
    document({ key, value: null }),
    document({ key, value: first }),
    document({ ...live, deleted: "false" }),
    document({ ...live, deleted: undefined })
  ]) {
    rejected(source)
  }
})

test("even tombstones and other preferences need a complete safe timestamp", () => {
  for (const timestamp of [
    undefined,
    null,
    {},
    { ...stamp, wallMs: -1 },
    { ...stamp, wallMs: Number.MAX_SAFE_INTEGER + 1 },
    { ...stamp, counter: -1 },
    { ...stamp, counter: 0.5 },
    { ...stamp, counter: "0" },
    { ...stamp, deviceId: "" },
    { ...stamp, deviceId: "bad\nclock" }
  ]) {
    rejected(document({ key, value: null, deleted: true, timestamp }))
    rejected(document({ key, value: [first] }, { key: "other", value: false, timestamp }))
  }
})

test("both workspace lists reject duplicate identities, malformed IDs and holes", () => {
  for (const invalid of [
    [a, a],
    [a, first],
    [remote, remote.toUpperCase()],
    [a, "not-a-uuid"],
    [a, ""],
    [a, other + "\n"],
    [a, [b]],
    [a, null],
    [a, 1],
    Array(1)
  ]) {
    rejected(document({ key, value: invalid }))
    rejected(pins(first), invalid)
  }
  rejected(pins(first), a)
})

test("hidden or unknown workspaces and mismatched anchors cannot be edited", () => {
  const source = pins(first, remote, second)
  for (const change of [
    { id: other, pinned: true },
    { id: remote, pinned: false },
    drop(remote, "pinned", "after", a),
    drop(a, "pinned", "before", other),
    drop(a, "pinned", "before", remote),
    drop(a, "pinned", "after", first),
    drop(a, "pinned", "before", c),
    drop(a, section, "after", second),
    drop(a, "list", "after", other)
  ]) {
    assert.throws(() => pinEdits(source, ids, change))
  }
  assert.throws(() => pinEdits(pins(remote), ids, drop(a, "pinned")))
})

test("only exact menu and drop requests can edit pins", () => {
  const move = drop(a, "pinned", "after", second)
  for (const change of [
    undefined,
    null,
    [],
    { id: a },
    { id: a, pinned: "true" },
    { id: a, pinned: true, extra: undefined },
    { id: a, pinned: true, action: "assign" },
    { ...move, action: "sideways" },
    { ...move, action: "assign" },
    { ...move, key: "list" },
    { ...move, anchor: "" },
    { ...move, revision: "" },
    { ...move, revision: "unsafe\nrevision" },
    { ...move, extra: true }
  ]) {
    assert.throws(() => pinEdits(pins(first, second), ids, change))
  }
})

test("reading inputs cannot run accessors, proxy traps or serialization hooks", () => {
  let reads = 0
  function read() {
    reads++
    return a
  }

  const source = pins(first)
  const computed = Object.defineProperty([a], 0, { get: read })
  rejected(document({ key, value: computed }))
  rejected(source, computed)
  rejected(new Proxy(source, { getPrototypeOf: read }))
  rejected(Object.create(source))
  const change = { id: a, pinned: false }
  assert.throws(() => pinEdits(source, ids, { ...change, toJSON: read }))
  assert.throws(() => pinEdits(source, ids, Object.defineProperty(change, "id", { get: read })))
  assert.equal(reads, 0)
})
