import assert from "node:assert/strict"
import test from "node:test"

import {
  browser,
  builtin,
  bundled,
  createdAt,
  desktop,
  fake,
  installed
} from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"

const later = "2026-01-02T03:05:05.000Z"
const encoded = "service%2Fa%20%3F%23%25"
const accountPath = "plugins/" + encoded + "/accounts"
const eventsPath = "plugins/events/subscriptions"

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function actions(page) {
  return [...(page.actions ?? []), ...rows(page).flatMap((row) => row.actions ?? [])]
}

function action(page, title) {
  const found = actions(page).find((item) => item.title === title)
  assert.ok(found, title)
  assert.notEqual(typeof found.run, typeof found.change)
  return found
}

function open(page, title) {
  const row = rows(page).find((item) => item.title === title)
  assert.ok(row?.actions?.[0]?.run, title)
  return row.actions[0].run({})
}

async function detail(state, title = "Issues") {
  return open(await pluginsPanel(state), title)
}

function destructive(page, title) {
  const item = action(page, title)
  assert.equal(item.destructive, true)
  assert.ok(item.confirm)
  return item.change
}

test("read-only navigation groups and orders plugins and exposes only display metadata", async () => {
  const plugin = bundled()
  const state = fake(
    installed({ name: "Tool 10", id: "ten" }),
    builtin("computer", "computerUse", "Computer Use"),
    plugin,
    builtin("browser", "browserUse", "Browser Use"),
    installed({ name: "Tool 2", id: "two", connectionState: "expired", detail: "private" })
  )
  state.write = undefined
  const root = await pluginsPanel(state)
  assert.deepEqual(
    root.groups.map((group) => group.title),
    ["Built-in Tools", "Plugins"]
  )
  assert.deepEqual(
    rows(root).map((row) => row.title),
    ["Browser Use", "Computer Use", "Issues", "Tool 2", "Tool 10"]
  )
  assert.equal(rows(root)[3].detail, "Needs sign-in")
  const page = await open(root, "Issues")
  for (const [title, expected] of [
    ["Tools", "Find"],
    ["Skills", "Triage"],
    ["Panes", "Board"],
    ["Events", "Updated"]
  ]) {
    const list = await open(page, title)
    assert.equal(rows(list)[0].title, expected)
    assert.equal((await list.back()).title, "Issues")
    if (title === "Tools") assert.equal(rows(list)[0].value, "App")
    assert.doesNotMatch(JSON.stringify(list), /private|service\/a|dev\.example/)
  }
  assert.equal(
    actions(page).some((item) => item.change),
    false
  )
  assert.doesNotMatch(
    JSON.stringify([root, page]),
    /private|service\/a|dev\.example|codevisor-plugin|oauth/i
  )
  assert.equal(
    state.reads.some((path) => path.endsWith("/tools")),
    false
  )
  assert.deepEqual(state.writes, [])
})

test("Codevisor is always on and its local tool list filters other servers and private text", async () => {
  const state = fake(builtin("codevisor", "codevisor", "Codevisor"))
  const tool = {
    serverId: "codevisor",
    serverName: "Codevisor",
    name: "list",
    inputSchema: { private: true }
  }
  state.data["mcps/codevisor/tools"] = [
    { ...tool, title: "List chats", description: "https://private.invalid" },
    { ...tool, name: "read", description: "Bearer private" },
    { ...tool, serverId: "other", title: "Private" }
  ]
  const page = await detail(state, "Codevisor")
  assert.equal(rows(page)[0].value, "Always on")
  assert.equal(
    actions(page).some((item) => item.change),
    false
  )
  assert.deepEqual(rows(await open(page, "Tools")), [{ title: "List chats" }, { title: "read" }])
  assert.deepEqual(state.writes, [])
})

test("Browser Use rechecks setup before enabling and never starts installation", async () => {
  const plugin = builtin("browser", "browserUse", "Browser Use")
  Object.assign(plugin, { enabled: false, connectionState: "disconnected" })
  const state = fake(plugin)
  state.data["browser-use"] = { ...browser, managedAvailable: false }
  const locked = await detail(state, plugin.name)
  assert.equal(
    actions(locked).some((item) => item.change),
    false
  )
  state.data["browser-use"] = browser
  const enable = action(await action(locked, "Refresh").run({}), "Enable")
  assert.ok(enable.confirm)
  state.data["browser-use"] = { ...browser, managedAvailable: false }
  await assert.rejects(enable.change({}), /changed/)
  assert.deepEqual(state.writes, [])
  state.data["browser-use"] = browser
  state.reply = () => Object.assign(plugin, { enabled: true, connectionState: "connected" })
  const page = await enable.change({})
  assert.equal(rows(page)[0].checked, true)
  assert.deepEqual(state.writes, [
    { method: "PATCH", path: "mcps/browser", body: { enabled: true }, status: 200 }
  ])
  assert.equal(state.refreshes, 1)
})

test("Computer Use can be disabled but cannot bypass the native permission check", async () => {
  const plugin = builtin("computer", "computerUse", "Computer Use")
  const state = fake(plugin)
  state.reply = () => Object.assign(plugin, { enabled: false, connectionState: "disconnected" })
  const page = await action(await detail(state, plugin.name), "Disable").change({})
  assert.deepEqual(state.writes, [
    { method: "PATCH", path: "mcps/computer", body: { enabled: false }, status: 200 }
  ])
  assert.match(page.groups[0].note, /Accessibility/)
  assert.equal(
    actions(page).some((item) => item.change),
    false
  )
})

test("single-machine toggles target the selected installed plugin and reject stale state", async () => {
  const plugin = installed({ enabled: false, connectionState: "disconnected", authType: "none" })
  const state = fake(plugin)
  const enable = action(await detail(state), "Enable")
  state.reply = () => Object.assign(plugin, { enabled: true, connectionState: "connecting" })
  const updated = await enable.change({ enabled: "false", path: "other", id: "other" })
  assert.equal(rows(updated)[0].checked, true)
  await assert.rejects(enable.change({}), /changed/)
  assert.deepEqual(state.writes, [
    { method: "PATCH", path: "mcps/" + encoded, body: { enabled: true }, status: 200 }
  ])
  assert.equal(state.refreshes, 1)
  assert.equal(
    state.reads.some((path) => path.endsWith("/tools")),
    false
  )
})

test("machine overrides use the server ID and preserve the shared plugin flag", async () => {
  const plugin = installed()
  const state = fake(plugin)
  state.data.machines.machines.push(desktop)
  const overlay = {
    key: "enable|local|Issues",
    value: { enabled: false },
    timestamp: { wallMs: 1, counter: 0, deviceId: "local" }
  }
  const entries = state.data["sync/mcp-overlays"].entries
  entries.push({ ...overlay, key: "enable|remote|Issues" })
  const page = await detail(state)
  state.reply = () => {
    entries.push(overlay)
    return { server: plugin, machineId: "local", disabledHere: true, enabled: false }
  }
  const off = await action(page, "Disable").change({})
  assert.equal(rows(off)[0].checked, false)
  assert.equal(
    actions(off).some((item) => item.title === "Sign Out"),
    false
  )
  state.reply = () => {
    entries[1] = { ...overlay, deleted: true, value: null }
    return { server: plugin, machineId: "local", disabledHere: false, enabled: true }
  }
  assert.equal(rows(await action(off, "Enable").change({}))[0].checked, true)
  assert.deepEqual(
    state.writes,
    [false, true].map((enabled) => ({
      method: "PUT",
      path: "mcps/" + encoded + "/machine-state",
      body: { enabled },
      status: 200
    }))
  )
})

test("sign-out and removal use distinct confirmations, responses and destinations", async () => {
  const plugin = installed()
  const state = fake(plugin)
  const page = await detail(state)
  state.reply = () => Object.assign(plugin, { connectionState: "needsAuthorization", toolCount: 0 })
  const signedOut = await destructive(page, "Sign Out")({})
  assert.equal(
    actions(signedOut).some((item) => item.title === "Sign Out"),
    false
  )
  assert.match(action(signedOut, "Remove Plugin").confirm, /every synced machine/)
  state.reply = () => {
    state.data.mcps = []
  }
  const root = await destructive(signedOut, "Remove Plugin")({})
  assert.equal(root.title, "Plugins")
  assert.match(rows(root).at(-1).title, /No plugins/)
  assert.deepEqual(state.writes, [
    { method: "POST", path: "mcps/" + encoded + "/oauth-disconnect", body: undefined, status: 200 },
    { method: "DELETE", path: "mcps/" + encoded, body: undefined, status: 204 }
  ])
  assert.equal(state.refreshes, 2)
})

test("removed, replaced, ambiguous, locked or stale targets cannot be changed", async () => {
  for (const mutate of [
    (state) => {
      state.data.mcps = []
    },
    (state) => {
      state.data.mcps[0].createdAt = later
    },
    (state) => {
      state.data.mcps[0].updatedAt = later
    },
    (state) => {
      state.data.mcps[0].canRemove = false
    },
    (state) => {
      state.data.mcps.push(installed({ name: "Other" }))
    },
    (state) => {
      state.info.machineId = "replacement"
    },
    (state) => {
      state.data.mcps[0].catalogId = "replacement"
    }
  ]) {
    const state = fake(installed())
    const remove = destructive(await detail(state), "Remove Plugin")
    mutate(state)
    await assert.rejects(remove({}), /changed|verify/)
    assert.deepEqual(state.writes, [])
  }

  const locked = fake(installed({ canEdit: false, canRemove: false, authType: "none" }))
  assert.equal(
    actions(await detail(locked)).some((item) => item.change),
    false
  )
})

test("account removal matches the catalog key and rechecks identity without displaying account data", async () => {
  const plugin = bundled()
  const state = fake(plugin)
  const account = {
    id: "account/#",
    plugin: plugin.catalogId,
    label: "Work",
    identity: "private",
    method: "oauth2",
    githubInstallations: [
      { id: "1", login: "private", kind: "user", suspended: false, repositorySelection: "all" }
    ],
    values: { project: "private" },
    secretsSet: ["private"],
    status: "ok",
    createdAt
  }
  state.data[accountPath] = {
    accounts: [account, { ...account, id: "other", plugin: "elsewhere" }]
  }
  const list = await open(await detail(state), "Accounts")
  assert.deepEqual(
    rows(list).map((row) => row.title),
    ["Work"]
  )
  assert.doesNotMatch(JSON.stringify(list), /private|account\/#/)
  const remove = destructive(list, "Sign Out")
  account.identity = "replacement"
  await assert.rejects(remove({}))
  assert.deepEqual(state.writes, [])
  account.identity = "private"
  state.reply = () => {
    state.data[accountPath].accounts = []
    return { removed: true }
  }
  assert.match(rows(await remove({}))[0].title, /No accounts/)
  assert.deepEqual(state.writes, [
    { method: "DELETE", path: accountPath + "/account%2F%23", body: undefined, status: 200 }
  ])
})

test("automations are scoped by server, checked against their chat and require a removal receipt", async () => {
  const plugin = bundled()
  const state = fake(plugin)
  const automation = {
    id: "automation?#",
    sessionId: "private",
    plugin: plugin.id,
    pluginName: plugin.name,
    event: "updated",
    explained: "When an issue changes",
    note: "Track changes",
    once: false,
    arguments: { repository: "private" },
    createdBy: "agent",
    pausedReason: "private",
    createdAt
  }
  state.data[eventsPath] = {
    subscriptions: [automation, { ...automation, id: "other", plugin: "other" }]
  }
  const list = await open(await detail(state), "Automations")
  assert.deepEqual(
    rows(list).map((row) => row.value),
    ["Paused"]
  )
  assert.doesNotMatch(JSON.stringify(list), /private|automation\?#/)
  const remove = destructive(list, "Remove")
  automation.sessionId = "replacement"
  await assert.rejects(remove({}))
  assert.deepEqual(state.writes, [])
  automation.sessionId = "private"
  state.reply = () => ({ removed: false })
  await assert.rejects(remove({}), /Couldn’t apply/)
  assert.deepEqual(state.writes, [
    { method: "DELETE", path: eventsPath + "/automation%3F%23", body: undefined, status: 200 }
  ])
})

test("pagination keeps lists bounded, preserves back navigation and skips ambiguous identities", async () => {
  const plugins = Array.from({ length: 200 }, (_, index) =>
    installed({ id: String(index), name: "Item " + index })
  )
  plugins.at(-1).capabilities = {
    ...bundled().capabilities,
    tools: Array.from({ length: 201 }, (_, index) => ({
      name: "Tool " + index,
      description: "a".repeat(700)
    }))
  }
  const state = fake(
    ...plugins,
    installed({ id: ".." }),
    installed({ name: "https://private.invalid" })
  )
  const root = await pluginsPanel(state)
  assert.equal(rows(root).length, 200)
  assert.doesNotMatch(JSON.stringify(root), /private|Issues/)
  const more = await action(root, "More").run({})
  assert.deepEqual(
    rows(more).map((item) => item.title),
    ["Item 199"]
  )
  const tools = await open(await open(more, "Item 199"), "Tools")
  assert.equal(rows(tools).length, 200)
  assert.equal(rows(tools)[0].detail.length, 512)
  const last = await action(tools, "More").run({})
  assert.equal(rows(last)[0].title, "Tool 200")
  assert.equal(rows(await last.back())[0].title, "Tool 0")
  assert.equal(rows(await more.back())[1].title, "Item 0")
})

test("transport errors are safe, retry is read-only and failed writes do not report a refresh", async () => {
  const state = fake()
  delete state.data.mcps
  const error = await pluginsPanel(state)
  assert.doesNotMatch(error.note, /private/)
  state.data.mcps = [installed()]
  const page = await open(await action(error, "Retry").run({}), "Issues")
  await page.back()
  assert.deepEqual(state.writes, [])
  state.reply = () => {
    throw new Error("private server message")
  }
  await assert.rejects(
    destructive(page, "Remove Plugin")({}),
    (cause) => !cause.message.includes("private")
  )
  assert.equal(state.refreshes, 0)
})

test("a missing overlay list falls back to the selected server’s machine state and checks ownership", async () => {
  const plugin = installed()
  const state = fake(plugin)
  delete state.data["sync/mcp-overlays"]
  const path = "mcps/" + encoded + "/machine-state"
  const machine = { machineId: "local", server: plugin, disabledHere: true, enabled: false }
  state.data[path] = machine
  const off = await detail(state)
  assert.equal(rows(off)[0].checked, false)
  machine.machineId = "remote"
  await assert.rejects(action(off, "Enable").change({}), /verify/)
  assert.deepEqual(state.writes, [])
})

test("navigation avoids GitHub installation probes and remote event discovery", async () => {
  const github = { ...bundled(), name: "GitHub", catalogId: "dev.codevisor/github" }
  const remote = installed({ id: "other", capabilities: bundled().capabilities })
  const state = fake(github, remote)
  const page = await detail(state, "GitHub")
  const accounts = rows(page).find((row) => row.title === "Accounts")
  assert.match(accounts.detail, /connect to GitHub/)
  assert.equal(accounts.actions[0].title, "View")
  await action(page, "Refresh").run({})
  assert.equal(
    rows(page).some((row) => row.title === "Automations"),
    false
  )
  assert.equal(
    state.reads.some((path) => path.startsWith("plugins/")),
    false
  )
  assert.deepEqual(state.writes, [])
})

test("a pending removal excludes overlapping writes even from another open detail", async () => {
  const state = fake(installed())
  const root = await pluginsPanel(state)
  const remove = destructive(await open(root, "Issues"), "Remove Plugin")
  const signOut = destructive(await open(root, "Issues"), "Sign Out")
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  state.reply = () => {
    started.resolve()
    return response.promise
  }
  const pending = remove({})
  await started.promise
  await assert.rejects(signOut({}), /in progress/)
  state.data.mcps = []
  response.resolve()
  await pending
  assert.equal(state.writes.length, 1)
})
