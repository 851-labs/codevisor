import assert from "node:assert/strict"
import { test } from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { machineHarnesses, catalogPath } from "./remote-harness-fixture.mjs"
import { remoteHarnessStatus } from "./remote-harnesses.mjs"
import { remoteSettingsStatus } from "./remote-settings.mjs"
import { action, finish, line, page, start } from "./settings-transport-fixture.mjs"
import { settingsTransport } from "./settings-transport.mjs"

const base = "harnesses/claude-code"
const activate = base + "/accounts/work/activate"

test("the relay permits only the declared settings operations for each section", () => {
  for (const path of [
    "info",
    catalogPath,
    "harnesses/codex/bundled-app",
    base + "/accounts",
    "harnesses/opencode/accounts/alpha/providers",
    "harnesses/pi/providers"
  ]) {
    assert.equal(remoteSettingsStatus("harnesses", "GET", path), 200)
    assert.equal(remoteHarnessStatus("GET", path, "{}"), undefined)
  }
  for (const [method, path, body, status] of [
    ["PATCH", base, { enabled: true }, 200],
    ["POST", "harnesses/rescan", {}, 200],
    ["POST", "harnesses/check-updates", { harnessIds: ["gemini", "codex"] }, 200],
    ["POST", activate, {}, 200],
    ["POST", base + "/install", { methodId: "brew" }, 202],
    ["POST", base + "/update", {}, 202],
    ["POST", "harnesses/codex/bundled-app/update", {}, 202],
    ["POST", "harnesses/opencode/accounts", { label: "Studio" }, 201],
    ["PATCH", "harnesses/opencode/accounts/work", { label: "Office" }, 200],
    ["DELETE", "harnesses/opencode/accounts/work", undefined, 204]
  ]) {
    assert.equal(
      remoteSettingsStatus("harnesses", method, path, JSON.stringify(body)),
      status,
      path
    )
    assert.equal(remoteSettingsStatus("other", method, path, JSON.stringify(body)), undefined)
    if (path !== "harnesses/check-updates")
      assert.equal(remoteSettingsStatus("updates", method, path, JSON.stringify(body)), undefined)
  }
})

test("unsupported operations, extra fields and malformed paths never reach a computer", () => {
  for (const [method, path, body] of [
    ["POST", "updates/run", { harnessIds: ["gemini"] }],
    ["POST", base + "/install", { methodId: "npm", command: "external" }],
    ["POST", base + "/install", { methodId: "not-listed" }],
    ["POST", base + "/update", { force: true }],
    ["PATCH", base, { enabled: 1 }],
    ["PATCH", base, { enabled: true, extra: true }],
    ["POST", "harnesses/unknown/update", {}],
    ["POST", "harnesses/check-updates", { harnessIds: ["custom"] }],
    ["POST", "harnesses/opencode/accounts", { label: "\n Work" }],
    ["POST", "harnesses/opencode/accounts", { label: "x", url: "example" }],
    ["POST", base + "/accounts/a/logout", {}],
    ["POST", base + "/accounts/%2E%2E/activate", {}],
    ["POST", base + "/accounts/work/activate/extra", {}],
    ["POST", "harnesses/pi/accounts/work/activate", {}],
    ["DELETE", base + "/accounts/work"],
    ["DELETE", "harnesses/opencode/accounts/default"],
    ["DELETE", "harnesses/opencode/accounts/SHARED-x"],
    ["GET", "harnesses/pi/providers/../accounts"],
    ["GET", "harnesses/other/accounts"],
    ["GET", "sync/settings"],
    ["GET", "/info"],
    ["GET", "info?"],
    ["GET", {}]
  ])
    assert.equal(
      remoteHarnessStatus(method, path, JSON.stringify(body)),
      undefined,
      JSON.stringify(path)
    )
  assert.equal(remoteHarnessStatus("PATCH", base, '{"enabled":false,"enabled":true}'), undefined)
})

async function office(t, options = {}) {
  const f = await activeOffice(t)
  const remote = machineHarnesses(f.data, options.id, options.title)
  const machine = {
    id: "this-mac",
    kind: "local",
    machineId: "home-db",
    platform: "darwin",
    name: "Studio",
    version: "1"
  }
  const reads = []
  const open = settingsTransport({
    ...f.api,
    record: { port: 0 },
    info: machine,
    mode: options.mode ?? "interactive",
    live: !options.mode,
    checkedRead: async (path) => {
      reads.push(path)
      if (path === "info") return machine
      if (path === catalogPath)
        return [
          { ...remote.harness, readiness: { state: "ready", version: "1.7.0", path: "/example" } }
        ]
      if (path === "sync/harness-readiness") return { namespace: "harness-readiness", entries: [] }
      if (path === "sync/harnesses") return { namespace: "harnesses", entries: [] }
      throw new Error("Unexpected local read.")
    },
    refresh: () => {},
    connections: () => f.fleet
  })
  return { ...f, remote, reads, open }
}

function pick(panel, section, computer, button) {
  const group = panel.groups.find((g) => g.title === section)
  assert.ok(group, section)
  const target = group.rows.find((row) => row.title === computer)
  assert.ok(target, computer)
  const selected = { ...panel, actions: [], groups: [{ rows: [target] }] }
  return action(selected, button)
}

async function details(f, title = f.remote.title) {
  const initial = await page(f.open, start("harnesses"))
  const input = pick(initial, title, "Upstairs", "Details")
  return page(f.open, input)
}
async function accounts(f) {
  const info = await details(f)
  return page(
    f.open,
    action(info, f.remote.id === "opencode" ? "Manage Profiles" : "Manage Accounts")
  )
}

test(
  "the reader groups local and connected versions without revealing implementation details",
  mac,
  async (t) => {
    const f = await office(t)
    const list = await page(f.open, start("harnesses"))
    assert.deepEqual(
      list.groups.map((g) => g.title),
      ["Computers", "Claude Code", "Gemini CLI"]
    )
    assert.deepEqual(
      list.groups[1].rows.map((r) => [r.title, r.detail]),
      [
        ["This Mac", "Ready · 1.7.0"],
        ["Upstairs", "Ready · 2.1.0"]
      ]
    )
    assert.doesNotMatch(
      JSON.stringify(list),
      /Private diagnostic|example installer|synthetic\/bin|Personal|local-account/
    )
    assert.deepEqual(f.remote.reads, [catalogPath])
    assert.equal(f.remote.writes.length, 0)
    const info = await page(f.open, pick(list, "Claude Code", "Upstairs", "Details"))
    assert.equal(info.note, "")
    assert.equal(info.groups[0].title, "Upstairs")
    assert.equal(info.groups[0].rows[1].value, "2.1.0")
    const back = await page(f.open, { ...start("harnesses"), token: info.token })
    assert.equal(back.groups[0].title, "Computers")
    const managed = await page(f.open, pick(back, "Computers", "Upstairs", "Manage"))
    assert.equal(managed.note, "Upstairs")
    const opened = await page(f.open, action(managed, "Details"))
    const computer = await page(f.open, { ...start("harnesses"), token: opened.token })
    assert.equal(computer.groups[0].title, "Installed")
    assert.equal(computer.note, "Upstairs")
  }
)

test(
  "the account selector verifies and activates an existing account only on its owning computer",
  mac,
  async (t) => {
    const f = await office(t)
    const list = await accounts(f)
    assert.equal(list.groups[0].title, "Upstairs")
    assert.equal(list.groups[0].rows.find((row) => row.title === "Personal").value, "Active")
    assert.doesNotMatch(JSON.stringify(list), /Sign In…|Remove Account|Sign Out|Add Account/)
    const input = action(list, "Use")
    assert.equal(input.confirmed, true)
    const prompt = list.groups[0].rows.find((row) => row.title === "Work").actions[0].confirm
    assert.match(prompt, /Upstairs/)
    assert.match(prompt, /Work/)
    const changed = await page(f.open, input)
    assert.equal(changed.groups[0].rows.find((row) => row.title === "Work").value, "Active")
    assert.equal((await f.open(line(input))).ok, false)
    assert.deepEqual(f.remote.writes, [{ method: "POST", path: activate, body: {} }])
    assert.deepEqual(f.reads, [catalogPath])
  }
)

test("unconfirmed changes and replaced accounts cannot switch active profiles", mac, async (t) => {
  const f = await office(t)
  const list = await accounts(f)
  const request = action(list, "Use")
  assert.equal((await f.open(line({ ...request, confirmed: false }))).ok, false)
  const next = await accounts(f)
  f.remote.rows[1].label = "Different"
  const failure = await finish(f.open, action(next, "Use"))
  assert.equal(failure.ok, false)
  assert.deepEqual(f.remote.writes, [])
})

test(
  "an inconclusive activation receipt cannot be treated as success or retried",
  mac,
  async (t) => {
    const f = await office(t)
    const list = await accounts(f)
    f.remote.skip = true
    const input = action(list, "Use")
    const receipt = await finish(f.open, input)
    assert.equal(receipt.ok, false)
    assert.equal((await f.open(line(input))).ok, false)
    assert.equal(f.remote.writes.length, 1)
  }
)

test("a changed cloud identity cannot apply a remote harness preference", mac, async (t) => {
  const f = await office(t)
  const info = await details(f)
  f.account.userId = "changed"
  const failure = await finish(f.open, action(info, "Disable"))
  assert.equal(failure.ok, false)
  assert.deepEqual(f.remote.writes, [])
})

test("enabling and disabling refresh only the selected server", mac, async (t) => {
  const f = await office(t)
  const info = await details(f)
  const changed = await page(f.open, action(info, "Disable"))
  assert.equal(changed.groups.find((g) => g.title === "Preferences").rows[0].checked, false)
  await page(f.open, action(changed, "Enable"))
  assert.deepEqual(f.remote.writes, [
    { method: "PATCH", path: base, body: { enabled: false } },
    { method: "PATCH", path: base, body: { enabled: true } }
  ])
})

test(
  "an explicit install uses only the selected supported method after validating the target",
  mac,
  async (t) => {
    const f = await office(t)
    const info = await details(f, "Gemini CLI")
    const updated = await page(f.open, action(info, "Install"))
    assert.match(updated.note, /Installation requested/)
    assert.deepEqual(f.remote.writes, [
      { method: "POST", path: "harnesses/gemini/install", body: { methodId: "npm" } }
    ])
    assert.doesNotMatch(JSON.stringify(updated), /example installer/)
  }
)

test(
  "a changed installer cannot execute even if its public name stayed the same",
  mac,
  async (t) => {
    const f = await office(t)
    const info = await details(f, "Gemini CLI")
    f.remote.others[0].installMethods[0].command = "changed"
    const reply = await finish(f.open, action(info, "Install"))
    assert.equal(reply.ok, false)
    assert.deepEqual(f.remote.writes, [])
  }
)

test(
  "opening a computer's roster supports rescan and update checks without hidden local operations",
  mac,
  async (t) => {
    const f = await office(t)
    const initial = await page(f.open, start("harnesses"))
    const selected = await page(f.open, pick(initial, "Computers", "Upstairs", "Manage"))
    const again = await page(f.open, action(selected, "Rescan"))
    await page(f.open, action(again, "Check for Updates"))
    assert.deepEqual(f.remote.writes, [
      { method: "POST", path: "harnesses/rescan", body: {} },
      { method: "POST", path: "harnesses/check-updates", body: { harnessIds: ["claude-code"] } }
    ])
    assert.deepEqual(f.reads, [catalogPath])
  }
)

test(
  "offline computers remain visible, retry without carrying over controls and do not block local work",
  mac,
  async (t) => {
    const f = await office(t)
    f.remote.offline = true
    const initial = await page(f.open, start("harnesses"))
    assert.match(initial.groups[0].rows[1].detail, /connection/)
    assert.equal(initial.groups[0].rows[1].actions.length, 0)
    assert.equal(initial.groups[1].rows.length, 1)
    f.remote.offline = false
    const next = await page(f.open, action(initial, "Refresh"))
    assert.equal(next.groups[1].rows.length, 2)
    assert.deepEqual(f.remote.writes, [])
  }
)

test("read-only clients do not open remote harness settings", mac, async (t) => {
  const f = await office(t, { mode: "read-only" })
  const result = await page(f.open, start("harnesses"))
  assert.doesNotMatch(JSON.stringify(result), /Upstairs/)
  assert.deepEqual(f.remote.reads, [])
  assert.deepEqual(f.remote.writes, [])
})

test(
  "the selected OpenCode profile is the only account removed after confirmation",
  mac,
  async (t) => {
    const f = await office(t, { id: "opencode", title: "OpenCode" })
    const profiles = await accounts(f)
    const choice = pick(profiles, "Profiles", "Work", "Manage…")
    const options = await page(f.open, choice)
    const remove = action(options, "Remove")
    assert.equal(remove.confirmed, true)
    const saved = await page(f.open, remove)
    assert.deepEqual(
      saved.groups[0].rows.map((row) => row.title),
      ["Personal"]
    )
    assert.deepEqual(f.remote.writes, [
      { method: "DELETE", path: "harnesses/opencode/accounts/work", body: undefined }
    ])
  }
)

test(
  "Pi shows the provider methods from the selected machine without starting sign-in",
  mac,
  async (t) => {
    const f = await office(t, { id: "pi", title: "Pi" })
    const original = f.data.harnessSettings
    f.data.harnessSettings = async (method, path, body) => {
      if (path === "harnesses/pi/providers" && method === "GET") {
        return { status: 200, value: [{ name: "Nimbus", id: "nimbus", methods: ["apiKey"] }] }
      }
      return original(method, path, body)
    }
    const selected = await details(f)
    const providers = await page(f.open, action(selected, "Manage Providers"))
    assert.match(providers.note, /Upstairs/)
    assert.match(JSON.stringify(providers), /Nimbus/)
    assert.doesNotMatch(JSON.stringify(providers), /Sign In|Connect…/)
    assert.deepEqual(f.remote.writes, [])
  }
)
