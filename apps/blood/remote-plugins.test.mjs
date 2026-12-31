import assert from "node:assert/strict"
import { test } from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { catalog, entryPath, pluginPath, remotePlugins } from "./remote-plugin-fixture.mjs"
import { remoteSettingsStatus } from "./remote-settings.mjs"
import { bundled, desktop, fake } from "./settings-plugins-fixture.mjs"
import { action, finish, line, page, start } from "./settings-transport-fixture.mjs"
import { settingsTransport } from "./settings-transport.mjs"

const installed = { ...mac, skip: process.platform !== "darwin" }
const install = entryPath + "/install"
const account = "plugins/dev.example%2Fissues/accounts"
const events = "plugins/events/subscriptions"
const state = pluginPath + "/machine-state"
const status = (method, path, body) =>
  remoteSettingsStatus("plugins", method, path, JSON.stringify(body))

test("the plugin relay limits requests to supported settings actions", () => {
  for (const path of [
    "info",
    "mcps",
    "sync/mcp-overlays",
    "browser-use",
    "machines",
    events,
    account,
    catalog,
    entryPath,
    entryPath + "/sign-in",
    state,
    pluginPath + "/tools"
  ])
    assert.equal(status("GET", path), 200, path)
  for (const [verb, path, body, expected] of [
    ["POST", install, { values: {} }, 200],
    ["POST", install, { values: { "env:REGION": "eu", "arg:0": "options" } }, 200],
    ["DELETE", account + "/one", undefined, 200],
    ["DELETE", events + "/two", undefined, 200],
    ["PATCH", "mcps/computer", { enabled: false }, 200],
    ["PATCH", "mcps/browser", { enabled: true }, 200],
    ["PUT", state, { enabled: false }, 200],
    ["PATCH", pluginPath, { enabled: true }, 200],
    ["POST", pluginPath + "/oauth-disconnect", undefined, 200],
    ["DELETE", pluginPath, undefined, 204]
  ]) {
    assert.equal(status(verb, path, body), expected, path)
    assert.equal(remoteSettingsStatus("harnesses", verb, path, JSON.stringify(body)), undefined)
  }
})

test("other paths, Computer Use enablement, custom commands and credential fields are not allowed", () => {
  for (const [verb, path, body] of [
    ["GET", "plugins/catalog?bogus=1"],
    ["GET", "sync/plugins"],
    ["GET", "mcps", {}],
    ["GET", "mcps/../tools"],
    ["GET", "mcps/%2F..%2F/tools"],
    ["GET", "mcps/%zz/tools"],
    ["GET", "mcps/foo/tools/extra"],
    ["GET", "mcps/foo/machine-state "],
    ["GET", "plugins/name/accounts/id"],
    ["GET", "mcps/browser/oauth-disconnect"],
    ["DELETE", "mcps/computer"],
    ["DELETE", "mcps/browser"],
    ["DELETE", "mcps/codevisor"],
    ["DELETE", account],
    ["DELETE", events + "/../x"],
    ["DELETE", pluginPath, {}],
    ["PATCH", "mcps/computer", { enabled: true }],
    ["PUT", "mcps/computer/machine-state", { enabled: true }],
    ["PATCH", "mcps/codevisor", { enabled: false }],
    ["PATCH", pluginPath, { enabled: 1 }],
    ["PATCH", pluginPath, { enabled: true, other: false }],
    ["POST", pluginPath + "/oauth-connect"],
    ["POST", "mcps", { command: "example" }],
    ["POST", account, { values: {} }],
    ["POST", "plugins/catalog/install", { values: {} }],
    ["POST", install, { values: {}, extra: 0 }],
    ["POST", install, { values: ["x"] }],
    ["POST", install, { values: { "header:X-API": "example" } }],
    ["POST", install, { values: { "env:SECRET": "example" } }],
    ["POST", install, { values: { "env:REGION": "eu\n" } }],
    ["POST", install, { values: { "env:REGION": "eu", "env:region": "us" } }]
  ])
    assert.equal(status(verb, path, body), undefined, path)
})

async function office(t, mode = "interactive") {
  const f = await activeOffice(t)
  const remote = remotePlugins(f.data)
  const local = fake(bundled())
  const policy = { userId: "example", blockedPublishers: [] }
  const consents = []
  const open = settingsTransport({
    ...f.api,
    mode,
    live: mode === "interactive",
    record: { port: 0 },
    info: { ...f.api.info, platform: "darwin", version: "1" },
    checkedRead: local.get,
    refresh: () => {},
    connections: () => f.fleet,
    cloud: async (op, fields) => {
      if (op === "preferences") return structuredClone(policy)
      if (op === "consent") {
        consents.push(fields)
        return { ok: true }
      }
      throw new Error("Unexpected request.")
    }
  })
  const initial = () => page(open, start("plugins"))
  const visit = (panel, title) => page(open, action(panel, title))
  const root = async () => visit(await initial(), "View Plugins")
  const details = async (title = "Issues") => {
    const panel = await root()
    const row = panel.groups.flatMap((g) => g.rows).find((item) => item.title === title)
    assert.ok(row, title)
    return visit({ ...panel, groups: [{ rows: [row] }] }, "Details")
  }
  return { ...f, local, remote, policy, consents, open, initial, visit, root, details }
}

test(
  "the local plugin list names the connected computer without probing its providers",
  installed,
  async (t) => {
    const f = await office(t)
    const home = await f.initial()
    assert.equal(home.groups[0].title, "Connected Computers")
    assert.equal(home.groups[0].rows[0].title, "Upstairs")
    assert.deepEqual(f.remote.reads, [])
    const there = await f.visit(home, "View Plugins")
    assert.match(there.note, /Upstairs/)
    assert.ok(f.remote.reads.includes("mcps"))
    assert.doesNotMatch(JSON.stringify(there), /private|Add MCP|codevisor-plugin|service\/a/)
    const back = await page(f.open, { ...start("plugins"), token: there.token })
    assert.deepEqual(back.groups, home.groups)
    assert.deepEqual(f.remote.writes, [])
  }
)

test(
  "a confirmed toggle changes only the chosen computer and returns fresh state",
  installed,
  async (t) => {
    const f = await office(t)
    const panel = await f.details()
    const row = panel.groups[0].rows[0]
    assert.equal(row.title, "Upstairs")
    assert.equal(panel.note, "")
    assert.match(row.actions[0].confirm, /Disable Issues on Upstairs/)
    const apply = action(panel, "Disable")
    assert.equal((await f.open(line({ ...apply, confirmed: false }))).ok, false)
    assert.deepEqual(f.remote.writes, [])
    const off = await page(f.open, apply)
    assert.equal(off.groups[0].rows[0].checked, false)
    assert.equal((await f.open(line(apply))).ok, false)
    const on = await f.visit(off, "Enable")
    assert.equal(on.groups[0].rows[0].checked, true)
    assert.deepEqual(
      f.remote.writes,
      [true, false].map((value) => ({
        method: "PATCH",
        path: pluginPath,
        body: { enabled: !value }
      }))
    )
    assert.equal(f.local.data.mcps[0].enabled, true)
    assert.deepEqual(f.local.writes, [])
  }
)

test(
  "MCPs synced across machines use the selected machine's availability overlay",
  installed,
  async (t) => {
    const f = await office(t)
    f.remote.data.machines.machines.push(desktop)
    const original = await f.details()
    const off = await f.visit(original, "Disable")
    assert.equal(off.groups[0].rows[0].checked, false)
    assert.equal(f.remote.data.mcps[0].enabled, true)
    const on = await f.visit(off, "Enable")
    assert.equal(on.groups[0].rows[0].checked, true)
    assert.deepEqual(
      f.remote.writes,
      [false, true].map((enabled) => ({ method: "PUT", path: state, body: { enabled } }))
    )
  }
)

test("the selected computer cannot enable Computer Use from Blood", installed, async (t) => {
  const f = await office(t)
  const panel = await f.details("Computer Use")
  assert.match(JSON.stringify(panel), /Accessibility and Screen Recording/)
  assert.doesNotMatch(JSON.stringify(panel), /"Enable"|"Disable"|Remove Plugin/)
  assert.deepEqual(f.remote.writes, [])
})

test(
  "browser setup on another computer is checked again before enabling it",
  installed,
  async (t) => {
    const f = await office(t)
    f.remote.data.mcps.find((item) => item.id === "browser").enabled = false
    const request = action(await f.details("Browser Use"), "Enable")
    f.remote.data["browser-use"] = { managedAvailable: false }
    assert.equal((await finish(f.open, request)).ok, false)
    assert.deepEqual(f.remote.writes, [])
  }
)

test(
  "removal confirms sync effects, deletes once, and stays in the selected inventory",
  installed,
  async (t) => {
    const f = await office(t)
    const panel = await f.details()
    const remove = panel.actions.find((a) => a.title === "Remove Plugin")
    assert.match(remove.confirm, /Upstairs.*every synced machine/)
    assert.equal(remove.destructive, true)
    const next = await f.visit(panel, "Remove Plugin")
    assert.match(next.note, /Upstairs/)
    assert.doesNotMatch(JSON.stringify(next), /Issues/)
    assert.deepEqual(f.remote.writes, [{ method: "DELETE", path: pluginPath, body: undefined }])
    assert.equal(f.local.data.mcps.length, 1)
  }
)

for (const scenario of [
  "account",
  "blocked publisher",
  "install identity",
  "roster",
  "connection"
]) {
  test(
    "a change to the " + scenario + " invalidates the pending plugin decision",
    installed,
    async (t) => {
      const f = await office(t)
      const request = action(await f.details(), "Disable")
      if (scenario === "account") f.policy.userId = "other"
      if (scenario === "blocked publisher") f.policy.blockedPublishers.push("dev.example")
      if (scenario === "install identity")
        f.remote.data.mcps[0].createdAt = "2025-12-09T06:04:05.000Z"
      if (scenario === "roster") f.account.machines[1].name = "Downstairs"
      if (scenario === "connection") f.remote.offline = true
      const result = await finish(f.open, request)
      assert.equal(result.ok, false)
      assert.deepEqual(f.remote.writes, [])
      assert.deepEqual(f.local.writes, [])
    }
  )
}

async function review(f) {
  f.remote.data.mcps.shift()
  const list = await f.visit(await f.root(), "Browse Plugins")
  const entry = await f.visit(list, "Details")
  return f.visit(entry, "Add…")
}

test(
  "catalog installation records personal consent and verifies the plugin on the right machine",
  installed,
  async (t) => {
    const f = await office(t)
    const panel = await review(f)
    const add = action(panel, "Install")
    assert.match(panel.actions.find((a) => a.id === add.action).confirm, /Upstairs.*Install Issues/)
    assert.deepEqual(f.consents, [])
    const result = await page(f.open, add)
    assert.equal(result.title, "Issues")
    assert.equal(result.groups[0].rows[0].title, "Upstairs")
    assert.deepEqual(f.remote.writes, [{ method: "POST", path: install, body: { values: {} } }])
    assert.deepEqual(
      f.consents.map((c) => c.userId),
      ["example"]
    )
    assert.equal((await f.open(line(add))).ok, false)
  }
)

test("a review is invalidated when its publisher is newly blocked", installed, async (t) => {
  const f = await office(t)
  const panel = await review(f)
  f.policy.blockedPublishers.push("dev.example")
  const next = await f.visit(panel, "Install")
  assert.match(next.note, /changed/)
  assert.deepEqual(f.remote.writes, [])
  assert.deepEqual(f.consents, [])
})

test("viewer mode and signed-out users have only local plugin settings", installed, async (t) => {
  for (const mode of ["interactive", "read-only"]) {
    const f = await office(t, mode)
    f.policy.userId = null
    const panel = await f.initial()
    assert.doesNotMatch(JSON.stringify(panel), /Upstairs|View Plugins/)
    assert.deepEqual(f.remote.reads, [])
  }
})

async function remoteEntry(f, fields = []) {
  f.remote.data.mcps.shift()
  const url = "https://service.example.test"
  Object.assign(f.remote.data[entryPath], {
    source: "popular",
    url,
    transport: "http",
    install: { kind: "remote", url, fields }
  })
  const list = await f.visit(await f.root(), "Browse Plugins")
  return f.visit(list, "Details")
}

test(
  "checking an external provider needs confirmation on the named computer for each probe",
  installed,
  async (t) => {
    const f = await office(t)
    const path = entryPath + "/sign-in"
    f.remote.data[path] = { oauth: "required" }
    const panel = await remoteEntry(f)
    const probe = action(panel, "Check Sign-In")
    assert.equal(probe.confirmed, true)
    assert.match(JSON.stringify(panel), /Upstairs.*Allow the server/)
    assert.equal((await f.open(line({ ...probe, confirmed: false }))).ok, false)
    assert.equal(f.remote.reads.includes(path), false)
    const checked = await page(f.open, probe)
    assert.match(JSON.stringify(checked), /Required/)
    assert.equal((await f.open(line(probe))).ok, false)
    assert.equal(f.remote.reads.filter((p) => p === path).length, 1)
    assert.deepEqual(f.remote.writes, [])
  }
)

test("the connected catalog omits forms for private configuration fields", installed, async (t) => {
  const f = await office(t)
  const panel = await remoteEntry(f, [
    { key: "header:X-Team", label: "Team", type: "secret", required: true }
  ])
  assert.doesNotMatch(JSON.stringify(panel), /Add…|X-Team/)
  assert.deepEqual(f.remote.writes, [])
})

test(
  "failure on one computer can be retried without falling back to a local plugin",
  installed,
  async (t) => {
    const f = await office(t)
    f.remote.offline = true
    const list = await f.root()
    assert.match(list.note, /Upstairs.*Couldn’t load/)
    assert.doesNotMatch(JSON.stringify(list), /Issues/)
    f.remote.offline = false
    const retry = await f.visit(list, list.actions[0].title)
    assert.match(JSON.stringify(retry), /Issues/)
    assert.match(retry.note, /Upstairs/)
    assert.deepEqual(f.remote.writes, [])
  }
)
