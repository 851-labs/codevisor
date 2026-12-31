import assert from "node:assert/strict"
import { test } from "node:test"

import { bundled, fake } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsTransport } from "./settings-transport.mjs"

const catalog = "dev.example/issues"
const setup = { machine: "local", server: "", title: "Issues", catalog }
const path = "plugins/catalog/dev.example%2Fissues"
const root = { ...open, tab: "plugins", setup }
const plugin = { ...bundled(), id: "installed-issues" }
const installed = { ...setup, server: plugin.id }
const metadata = {
  id: catalog,
  name: setup.title,
  publisher: "dev.example",
  description: "Track issues",
  version: "1.2.3",
  source: "first-party",
  transport: "stdio",
  install: { kind: "bundled" },
  capabilities: plugin.capabilities
}

function fixture(...servers) {
  const state = fake(...servers)
  state.data[path] = structuredClone(metadata)
  state.secureFields = true
  state.blockedPublishers = () => []
  state.consent = { record: () => assert.fail("unexpected consent") }
  state.transport = (changes = {}) =>
    settingsTransport({
      mode: "interactive",
      live: true,
      info: state.info,
      signal: new AbortController().signal,
      record: { port: 0 },
      checkedRead: state.get,
      checkMachine: () => assert.fail("unexpected write"),
      refresh: state.refresh,
      ...changes
    })
  return state
}

test("a specific local setup opens the real installed plugin and Back opens all plugins", async () => {
  const state = fixture(plugin)
  const service = state.transport()
  const panel = await load(service, { ...root, setup: installed })
  assert.equal(panel.title, "Issues")
  assert.equal(panel.back, true)
  if (process.platform === "darwin")
    assert.ok(panel.actions.some((action) => action.title === "Add Account…"))
  assert.ok(
    !state.reads.some(
      (key) => key.includes("catalog") || key.includes("accounts") || key.includes("oauth")
    )
  )
  const back = await load(service, click(panel, 0))
  assert.equal(back.title, "Plugins")
  assert.ok(back.groups.flatMap((group) => group.rows).some((row) => row.title === setup.title))
  assert.deepEqual(state.writes, [])
})

test("opening a not-yet-installed plugin shows its catalog details before consent", async () => {
  const state = fixture()
  const panel = await pluginsPanel({ ...state, setup })
  assert.equal(panel.title, setup.title)
  assert.equal(state.reads.filter((key) => key === path).length, 1)
  assert.ok(!state.reads.includes("plugins/catalog"))
  const add = panel.actions.find((entry) => entry.title === "Add…")
  assert.ok(add)
  assert.ok(!add.writing)
  const review = await add.run()
  assert.ok(
    review.actions.some((entry) => entry.title === "Install" && entry.confirm && entry.change)
  )
  assert.deepEqual(state.writes, [])
})

test("an earlier install request finds the now-installed plugin without requesting the catalog", async () => {
  const state = fixture(plugin)
  const panel = await pluginsPanel({ ...state, setup })
  assert.equal(panel.title, setup.title)
  assert.ok(!state.reads.includes(path))
  assert.ok(panel.actions.some((action) => action.title === "Add Account…"))
  assert.deepEqual(state.writes, [])
})

test("stale or ambiguous installation targets do not fall through to another plugin or installation", async () => {
  for (const servers of [
    [],
    [{ ...plugin, name: "Different" }],
    [{ ...plugin, catalogId: "another/entry" }],
    [{ ...plugin, id: "replacement" }],
    [plugin, { ...plugin, id: "duplicate", name: "Duplicate" }],
    [plugin, { ...plugin, catalogId: "another/entry", name: "Conflict" }]
  ]) {
    const state = fixture(...servers)
    const panel = await pluginsPanel({ ...state, setup: installed })
    assert.match(panel.note, /changed or is no longer available/)
    assert.ok(!panel.actions?.length)
    assert.ok(!state.reads.includes(path))
    assert.deepEqual(state.writes, [])
  }
})

test("an unavailable or mismatched catalog entry never substitutes an unrelated setup", async () => {
  for (const change of [undefined, { name: "Different" }, { id: "dev.example/wrong" }]) {
    const state = fixture()
    if (change) Object.assign(state.data[path], change)
    else delete state.data[path]
    const panel = await pluginsPanel({ ...state, setup })
    assert.ok(panel.note)
    assert.ok(!panel.actions?.some((item) => item.writing || item.title === "Add…"))
    assert.deepEqual(state.writes, [])
  }
})

test("publisher preferences apply to direct links before discovery", async () => {
  for (const target of [setup, installed]) {
    const state = fixture(plugin)
    const panel = await pluginsPanel({
      ...state,
      setup: target,
      blockedPublishers: () => ["DEV.EXAMPLE"]
    })
    assert.ok(panel.note)
    assert.deepEqual(state.reads, [])
    assert.deepEqual(state.writes, [])
  }
})

test("malformed and wrong-machine targets cannot consume a live panel or reach discovery", async () => {
  const state = fixture(plugin)
  const service = state.transport()
  const panel = await load(service, root)
  const count = state.reads.length
  for (const change of [
    { setup: null },
    { setup: catalog },
    { setup: { ...setup, machine: "hardware" } },
    { setup: { ...setup, machine: "other" } },
    { setup: { ...setup, server: "../bad" } },
    { setup: { ...setup, catalog: "other#?" } },
    { setup: { ...setup, token: "hidden" } },
    { setup: { ...setup, title: "secret=demo" } },
    { tab: "harnesses" },
    { action: 1 },
    { token: panel.token },
    { confirmed: true },
    { project: "other" },
    { fields: [{ key: "name", value: "private" }] }
  ])
    assert.deepEqual(service(line({ ...root, ...change })), rejected, JSON.stringify(change))
  assert.equal(state.reads.length, count)
  assert.equal((await load(service, click(panel, 0))).title, "Plugins")
})

test("a read-only or developer worktree connection has no targeted settings route", () => {
  const state = fixture(plugin)
  for (const changes of [
    { mode: "read-only", live: false },
    { mode: undefined },
    { mode: undefined, live: false }
  ]) {
    const service = state.transport(changes)
    assert.deepEqual(service(line(root)), rejected)
  }
  assert.deepEqual(state.reads, [])
})
