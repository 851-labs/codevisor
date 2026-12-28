import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { sectionPreferences } from "./section-preferences.mjs"

const scope = "0123456789abcdef".repeat(4)
const otherScope = "b".repeat(64)
const local = { key: "section:local-20a688c9-526b-497e-8085-c905aaa71399", title: "Active" }
const renamed = { key: "section:in_review-2", title: "Review" }
const assigned = { key: "a".repeat(64), section: local.key }
const ungrouped = { key: "c".repeat(64), section: "list" }

function empty() {
  return { created: [], titles: [], removed: [], order: [], members: [] }
}

function fixture(t) {
  const repo = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "blood-sections-")))
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }))
  const directory = join(repo, "tmp", "blood", "profile")
  const path = join(directory, "workspace-sections.json")
  const store = sectionPreferences(repo, scope)

  function seed(profile) {
    fs.mkdirSync(directory, { recursive: true })
    const source = JSON.stringify(profile)
    fs.writeFileSync(path, source)
    return source
  }

  return { repo, directory, store, seed, contents: () => fs.readFileSync(path, "utf8") }
}

test("profiles without workspace ordering keep their original five arrays", (t) => {
  const { repo, store, contents } = fixture(t)
  const initial = store.load()
  assert.match(initial.revision, /^[0-9a-f]{64}$/)
  assert.deepEqual(initial, { revision: initial.revision, ...empty() })
  assert.deepEqual(store.save(initial), initial)
  assert.deepEqual(fs.readdirSync(repo), [])

  const longest = { key: "section:" + "x".repeat(128), title: "🌱".repeat(64) }
  const record = {
    created: [local],
    titles: [longest, renamed],
    removed: ["section:old"],
    order: [renamed.key, local.key, longest.key],
    members: [ungrouped, assigned]
  }
  const saved = store.save({ ...initial, ...record })
  assert.notEqual(saved.revision, initial.revision)
  assert.deepEqual(saved, { revision: saved.revision, ...record })
  assert.deepEqual(JSON.parse(contents()), { scopes: { [scope]: record } })
  assert.deepEqual(sectionPreferences(repo, scope).load(), saved)
  assert.deepEqual(store.save({ ...saved, workspaceOrder: [] }), saved)
  assert.deepEqual(store.save({ ...saved, ...empty() }), initial)
  assert.deepEqual(store.load(), initial)
})

test("pending edits to independent scopes survive alternating saves", (t) => {
  const { repo, store } = fixture(t)
  const other = sectionPreferences(repo, otherScope)
  const first = store.load()
  const second = other.load()
  assert.throws(() => other.save(first), /Stale/)

  first.created.push(local)
  store.save(first)
  second.titles.push(renamed)
  const saved = other.save(second)
  assert.deepEqual(store.load().created, [local])
  store.save({ ...store.load(), members: [assigned] })
  assert.deepEqual(other.load(), saved)
})

test("a stale revision cannot restore an old order or confirm a matching edit", (t) => {
  const { repo, store, contents } = fixture(t)
  const original = store.save({ ...store.load(), order: [local.key, renamed.key] })
  const other = sectionPreferences(repo, scope)
  const latest = other.save({ ...original, order: [renamed.key, local.key] })
  const before = contents()

  assert.throws(() => store.save(original), /Stale/)
  assert.throws(() => store.save({ ...original, order: latest.order }), /Stale/)
  assert.equal(contents(), before)
  assert.deepEqual(store.load(), latest)
})

test("edits retain current settings and per-key metadata without exposing them", (t) => {
  const { store, seed, contents } = fixture(t)
  const record = {
    ...empty(),
    created: [local],
    titles: [renamed],
    members: [assigned, ungrouped],
    workspaceOrder: [assigned, ungrouped]
  }
  const saved = store.save({ ...store.load(), ...record })
  const stored = {
    ...record,
    compact: true,
    created: [{ title: local.title, key: local.key, icon: "star" }],
    titles: [{ ...renamed, hidden: false }],
    members: [
      { ...assigned, tag: "one" },
      { ...ungrouped, tag: "two" }
    ],
    workspaceOrder: [{ ...assigned, tag: "first" }, ungrouped]
  }
  const unrelated = { [otherScope]: { order: null } }
  const before = seed({ layout: "wide", scopes: { ...unrelated, [scope]: stored } })
  assert.deepEqual(store.load(), saved)
  assert.deepEqual(store.save(saved), saved)
  assert.equal(contents(), before)

  const moved = { ...ungrouped, section: renamed.key }
  const next = store.save({
    ...saved,
    members: [{ ...moved, tag: "ignored" }, assigned],
    workspaceOrder: [moved, assigned]
  })
  assert.deepEqual(next.members, [moved, assigned])
  const members = [{ ...moved, tag: "two" }, stored.members[0]]
  const workspaceOrder = [moved, stored.workspaceOrder[0]]
  assert.deepEqual(JSON.parse(contents()), {
    layout: "wide",
    scopes: { ...unrelated, [scope]: { ...stored, members, workspaceOrder } }
  })
})

test("an interrupted move leaves both membership and order intact and retryable", (t) => {
  const { directory, store, contents } = fixture(t)
  const saved = store.save({ ...store.load(), created: [local] })
  const neighbor = { key: "d".repeat(64), section: local.key }
  const edit = { ...saved, members: [assigned], workspaceOrder: [neighbor, assigned] }
  const before = contents()
  const interrupt = t.mock.method(fs, "renameSync", () => {
    throw new Error("Interrupted replacement")
  })
  try {
    syncBuiltinESMExports()
    assert.throws(() => store.save(edit), /Interrupted replacement/)
  } finally {
    interrupt.mock.restore()
    syncBuiltinESMExports()
  }

  assert.equal(contents(), before)
  assert.deepEqual(fs.readdirSync(directory), ["workspace-sections.json"])
  assert.deepEqual(store.load(), saved)
  const retried = store.save(edit)
  assert.deepEqual(store.load(), { ...edit, revision: retried.revision })
})

function rejectProfile(f, edit, profile, error) {
  const before = f.seed(profile)
  assert.throws(() => f.store.load(), error)
  assert.throws(() => f.store.save(edit), error)
  assert.equal(f.contents(), before)
}

function rejectChanges(t, changes, error) {
  const f = fixture(t)
  const initial = f.store.load()
  for (const change of changes) assert.throws(() => f.store.save({ ...initial, ...change }), error)
  assert.deepEqual(fs.readdirSync(f.repo), [])

  for (const change of changes) {
    const profile = { scopes: { [scope]: { ...empty(), ...change } } }
    rejectProfile(f, initial, profile, error)
  }
}

test("malformed scope containers and incomplete records cannot be overwritten", (t) => {
  const f = fixture(t)
  const edit = { ...f.store.load(), created: [local] }
  for (const value of [null, [], 1, "scope"]) {
    rejectProfile(f, edit, { scopes: value }, /Invalid/)
    rejectProfile(f, edit, { scopes: { [scope]: value } }, /Invalid/)
  }
  rejectProfile(f, edit, { scopes: { [scope]: { created: [] } } }, /Invalid/)
})

test("scope, revision and member keys require exact lowercase SHA-256 hex strings", (t) => {
  const { repo, store } = fixture(t)
  const invalid = [
    undefined,
    null,
    [scope],
    scope.toUpperCase(),
    scope.slice(1),
    scope + "0",
    "g" + scope.slice(1),
    scope + "\n"
  ]
  for (const value of invalid) {
    assert.throws(() => sectionPreferences(repo, value), /scope/)
    assert.throws(() => store.save({ revision: value, ...empty() }), /revision/)
  }
  assert.deepEqual(fs.readdirSync(repo), [])
  const members = invalid.map((key) => ({ members: [{ key, section: "list" }] }))
  rejectChanges(t, members, /member key/)
})

test("all five base arrays and complete records are required", (t) => {
  rejectChanges(
    t,
    [
      { created: undefined },
      { titles: null },
      { removed: {} },
      { order: "section:one" },
      { members: false },
      { workspaceOrder: null },
      { workspaceOrder: ["workspace"] },
      { workspaceOrder: [{ key: "raw-id", section: "list" }] },
      { workspaceOrder: [{ ...assigned, section: "pinned" }] },
      { created: [null] },
      { titles: [renamed.key] },
      { members: [[]] },
      { members: [{ key: assigned.key }] }
    ],
    /Invalid/
  )
})

test("only local UUIDs can be created and only workspace destinations accept list", (t) => {
  const keys = ["section:", "section:A", "section:a/b", "section:" + "z".repeat(129), [local.key]]
  const invalid = keys.flatMap((key) => [
    { titles: [{ key, title: "Review" }] },
    { members: [{ ...assigned, section: key }] }
  ])
  invalid.push(
    { created: [renamed] },
    { created: [{ ...local, key: "section:local-not-a-uuid" }] },
    { titles: [{ ...renamed, key: "list" }] },
    { removed: ["list"] },
    { order: ["list"] },
    { members: [{ ...assigned, section: "List" }] }
  )
  rejectChanges(t, invalid, /Invalid .*key/)
})

test("titles must be trimmed, nonempty, well formed and at most 128 UTF-16 units", (t) => {
  const invalid = [
    null,
    1,
    "",
    " ",
    " Leading",
    "Trailing\u00a0",
    "a\nb",
    "a\u0085b",
    "a\ud800",
    "\udfff",
    "🌱".repeat(64) + "x"
  ]
  const changes = invalid.flatMap((title) => [
    { created: [{ ...local, title }] },
    { titles: [{ ...renamed, title }] }
  ])
  rejectChanges(t, changes, /Invalid section title/)
})

test("duplicate keys and conflicting creates, renames and removals are rejected", (t) => {
  rejectChanges(
    t,
    [
      { created: [local, { ...local, title: "Again" }] },
      { titles: [renamed, renamed] },
      { removed: [local.key, local.key] },
      { order: [renamed.key, local.key, renamed.key] },
      { members: [assigned, { ...assigned, section: "list" }] },
      { workspaceOrder: [assigned, { ...assigned, section: "list" }] },
      { created: [local], titles: [local] },
      { created: [local], removed: [local.key] },
      { titles: [renamed], removed: [renamed.key] }
    ],
    /Duplicate/
  )
})

test("each array fits its limit and rejects one more entry without truncation", (t) => {
  const { store } = fixture(t)
  const keys = Array.from({ length: 257 }, (_, i) => "section:" + i)
  const created = keys.map((_, i) => ({
    key: "section:local-00000000-0000-4000-8000-" + i.toString(16).padStart(12, "0"),
    title: "Local"
  }))
  const titles = keys.map((key) => ({ key, title: "Shared" }))
  const members = Array.from({ length: 513 }, (_, i) => ({
    key: i.toString(16).padStart(64, "0"),
    section: "list"
  }))

  const invalid = []
  const arrays = { created, titles, removed: keys, order: keys, members, workspaceOrder: members }
  for (const [field, entries] of Object.entries(arrays)) {
    const full = entries.slice(0, -1)
    store.save({ ...store.load(), ...empty(), [field]: full })
    assert.deepEqual(store.load()[field], full)
    invalid.push({ [field]: entries })
  }
  rejectChanges(t, invalid, /Too many/)
})
