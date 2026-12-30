import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeSyncEntries } from "../../../packages/sync/src/entries.ts"
import { botSetup } from "../bot-home-fixture.mjs"
import { managedClient } from "../worktree.mjs"
import { managedServer } from "./managed-fixture.mjs"

const key = "section:27cb9310-5cf0-4ea6-84cc-a28be56991db"
const path = "/v1/sync/bot-sections"
const mac = { skip: process.platform === "win32" }

async function fixture(t, mode = "interactive") {
  const sample = botSetup()
  const writes = []
  const data = {
    namespace: "bot-sections",
    entries: [
      {
        key,
        value: { name: "Team", position: "ffffffffffff8" },
        timestamp: { wallMs: 1, counter: 0, deviceId: "mac" }
      }
    ]
  }
  const state = { data, writes, sample, status: 200, save: true }
  sample.routes["PUT " + path] = (body) => {
    writes.push(body)
    const { merged } = mergeSyncEntries(data.entries, body.entries)
    if (state.save) data.entries = merged
    return { status: state.status, body: state.result ?? { ...data, entries: merged } }
  }
  const { home, pages, requests } = await managedServer(t, { routes: sample.routes })
  sample.register(pages)
  pages.set(path, data)
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  function apply(list, options, outer) {
    const request = {
      id: "fern",
      revision: list.layout?.revision,
      action: "assign",
      key,
      title: "",
      ...options
    }
    return client.botForm(
      "@bot-form:" + JSON.stringify({ op: "section", key: list.bot_list, request, ...outer })
    )
  }
  return Object.assign(state, { client, apply, requests, list: () => client.open("@bots") })
}

test(
  "move into an empty bot section and remove membership without reopening the home",
  mac,
  async (t) => {
    const { list, apply, writes, client, requests } = await fixture(t)
    const first = await list()
    const home = await client.open("bot:fern")
    assert.ok(home.bot_scope)
    assert.deepEqual(first.layout.sections, [{ key, title: "Team" }])
    const moved = await apply(first)
    assert.equal(moved.ok, true)
    assert.equal(moved.key, key)
    assert.equal(moved.bot_list, first.bot_list)
    assert.deepEqual(moved.layout.rows, [{ id: "fern", section: key }])
    assert.notEqual(moved.layout.revision, first.layout.revision)
    assert.equal((await apply(first)).ok, false)
    assert.equal((await apply(moved)).ok, false)
    const removed = await apply(moved, { key: "" })
    assert.equal(removed.ok, true)
    assert.equal(removed.layout.rows[0].section, "")
    assert.equal((await client.open("bot:fern")).bot_scope, home.bot_scope)
    assert.deepEqual(
      writes.map(({ entries }) =>
        entries.map(({ key: name, value, deleted }) => ({ key: name, value, deleted }))
      ),
      [
        [{ key: "member:fern", value: { section: key.slice(8) }, deleted: undefined }],
        [{ key: "member:fern", value: null, deleted: true }]
      ]
    )
    assert.deepEqual(
      requests.filter((s) => !s.startsWith("GET ")),
      ["PUT " + path, "PUT " + path]
    )
  }
)

test("create a new bot section and assign its first member in one merge", mac, async (t) => {
  const { list, apply, writes, data } = await fixture(t)
  const stamp = data.entries[0].timestamp
  stamp.wallMs = Date.now() + 100000
  const created = await apply(await list(), { action: "create", key: "", title: "Review 🐝" })
  assert.equal(created.ok, true)
  assert.equal(writes.length, 1)
  const [group, member] = writes[0].entries
  assert.match(group.key, /^section:[a-f0-9-]{36}$/)
  assert.equal(group.value.name, "Review 🐝")
  assert.equal(
    group.value.position,
    "ffffffffffffc8" + group.key.slice(8).replaceAll("-", "") + "8"
  )
  assert.deepEqual(member.value, { section: group.key.slice(8) })
  assert.equal(group.timestamp.counter, 1)
  assert.equal(member.timestamp.counter, 2)
  assert.equal(created.layout.sections.at(-1).key, group.key)
  const refreshed = await list()
  assert.equal(refreshed.bots[0].heading, "Review 🐝")
  assert.equal(refreshed.bots[0].section, group.key)
})

test("read-only retains bot grouping without enabling any section actions", mac, async (t) => {
  const { data, client, list, requests } = await fixture(t, "read-only")
  data.entries.push({ ...data.entries[0], key: "member:fern", value: { section: key.slice(8) } })
  const first = await list()
  assert.equal(first.bots[0].heading, "Team")
  assert.equal(first.layout, undefined)
  assert.deepEqual(first.bot_sections, [{ key, title: "Team" }])
  assert.equal(client.botForm, undefined)
  assert.ok(requests.every((s) => s.startsWith("GET ")))
})

test("malformed, stale, private and unrelated bot section requests are inert", mac, async (t) => {
  const { list, apply, writes } = await fixture(t)
  const first = await list()
  for (const options of [
    { id: "forged" },
    { action: "delete" },
    { key: "section:other" },
    { revision: "old" },
    { anchor: "new" },
    { key: "" },
    { title: "wrong" }
  ])
    assert.equal((await apply(first, options)).ok, false)
  for (const title of ["", " A", "a\nb", "a".repeat(129), "token=123", "/private/path"])
    assert.equal((await apply(first, { key: "", action: "create", title })).ok, false)
  assert.equal((await apply(first, {}, { key: "old" })).ok, false)
  await list()
  assert.equal((await apply(first)).ok, false)
  assert.deepEqual(writes, [])
})

for (const drift of [
  "replaced",
  "archived",
  "renamed",
  "deleted",
  "membership",
  "duplicate",
  "timestamp",
  "namespace"
]) {
  test("bot section move does not write after drift in " + drift, mac, async (t) => {
    const { data, list, apply, sample, writes } = await fixture(t)
    const first = await list()
    const item = data.entries[0]
    if (drift === "replaced") sample.session.createdAt = "2026-10-01T01:02:03Z"
    if (drift === "archived") sample.bot.isArchived = true
    if (drift === "renamed") item.value.name = "Another"
    if (drift === "deleted") item.deleted = true
    if (drift === "membership")
      data.entries.push({ ...item, key: "member:fern", value: { section: key.slice(8) } })
    if (drift === "duplicate") data.entries.push(item)
    if (drift === "timestamp") item.timestamp.counter = -1
    if (drift === "namespace") data.namespace = "workspace-sections"
    assert.equal((await apply(first)).ok, false)
    assert.deepEqual(writes, [])
  })
}

for (const fault of ["bad receipt", "wrong status", "missing persistence"]) {
  test("unconfirmed bot section move stops after one write on " + fault, mac, async (t) => {
    const state = await fixture(t)
    if (fault === "bad receipt") state.result = { namespace: "bot-sections", entries: [] }
    if (fault === "wrong status") state.status = 201
    if (fault === "missing persistence") state.save = false
    const first = await state.list()
    assert.equal((await state.apply(first)).ok, false)
    assert.equal((await state.apply(first)).ok, false)
    assert.equal(state.writes.length, 1)
  })
}

function extraSection(suffix, name, position) {
  return {
    key: "section:fea89183-6cf0-48af-b514-d3e50acdd60" + suffix,
    value: { name, position },
    timestamp: { wallMs: 2, counter: 0, deviceId: "team" }
  }
}

test(
  "rename a synced bot section without changing its position, then reorder both ways",
  mac,
  async (t) => {
    const { data, apply, list, writes } = await fixture(t)
    const entry = extraSection("a", "Next", "ffffffffffff9")
    const last = extraSection("b", "End", "ffffffffffffa")
    data.entries.push(entry, last)
    const options = { id: "", key: entry.key }
    const start = await list()
    const renamed = await apply(start, { ...options, action: "rename", title: "Experiments" })
    assert.equal(renamed.ok, true)
    assert.deepEqual(writes[0].entries[0].value, {
      name: "Experiments",
      position: entry.value.position
    })
    const raised = await apply(renamed, { ...options, action: "up" })
    assert.equal(raised.ok, true)
    assert.equal(raised.layout.sections[0].title, "Experiments")
    assert.equal((await apply(raised, { ...options, action: "up" })).ok, false)
    const restored = await apply(raised, { ...options, action: "down" })
    assert.equal(restored.ok, true)
    assert.deepEqual(restored.layout.sections, renamed.layout.sections)
    const position = writes[2].entries[0].value.position
    assert.ok(position > "ffffffffffff8" && position < "ffffffffffffa")
    const lowered = await apply(restored, { ...options, action: "down" })
    assert.equal(lowered.ok, true)
    assert.equal(lowered.layout.sections[2].key, entry.key)
    assert.equal((await apply(lowered, { ...options, action: "down" })).ok, false)
    assert.equal(writes.length, 4)
  }
)

test(
  "deleting a section removes just its membership and leaves the conversation and other sections intact",
  mac,
  async (t) => {
    const { data, apply, list, writes, client, requests } = await fixture(t)
    const next = extraSection("c", "Keep", "ffffffffffffc")
    function member(name, section) {
      return {
        key: "member:" + name,
        value: { section: section.slice(8) },
        timestamp: next.timestamp
      }
    }
    data.entries.push(next, member("fern", key), member("river", key), member("other", next.key))
    const first = await list()
    const home = await client.open("bot:fern")
    const result = await apply(first, { id: "", action: "delete" })
    assert.equal(result.ok, true)
    assert.deepEqual(result.layout.rows, [{ id: "fern", section: "" }])
    assert.deepEqual(result.layout.sections, [{ key: next.key, title: "Keep" }])
    assert.equal((await client.open("bot:fern")).bot_scope, home.bot_scope)
    assert.deepEqual(writes[0].entries.map((item) => item.key).toSorted(), [
      "member:fern",
      "member:river",
      key
    ])
    assert.ok(writes[0].entries.every((item) => item.deleted && item.value === null))
    assert.deepEqual(
      requests.filter((line) => !line.startsWith("GET ")),
      ["PUT " + path]
    )
  }
)

test(
  "changing the section or membership before delete and malformed header choices cannot write",
  mac,
  async (t) => {
    const state = await fixture(t)
    const start = await state.list()
    for (const options of [
      { action: "assign" },
      { action: "down" },
      { action: "up" },
      { action: "rename", title: "Team" },
      { action: "rename", title: "/path" },
      { action: "delete", key: "unknown" },
      { action: "delete", title: "Team" }
    ]) {
      assert.equal((await state.apply(start, { id: "", ...options })).ok, false)
    }
    state.data.entries.push({
      key: "member:fern",
      value: { section: key.slice(8) },
      timestamp: state.data.entries[0].timestamp
    })
    assert.equal((await state.apply(start, { id: "", action: "delete" })).ok, false)
    assert.deepEqual(state.writes, [])
  }
)
