import assert from "node:assert/strict"
import { test } from "node:test"

import { harnessesPanel } from "./settings-harnesses.mjs"

const catalog = "harnesses?include=lifecycle"
const bundled = "harnesses/codex/bundled-app"

function installed(overrides = {}) {
  return {
    id: "claude-code",
    name: "Claude Code",
    symbolName: "sparkle",
    source: "registry",
    launchKind: "executable",
    enabled: true,
    desiredEnabled: true,
    settings: { global: { installed: true, enabled: true } },
    readiness: { state: "ready", version: "2.1.0", path: "/private/bin/claude" },
    ...overrides
  }
}

function installMethod(kind, available = true, recommended = false) {
  return {
    id: kind,
    kind,
    available,
    recommended,
    label: "Private label",
    command: "Private installer"
  }
}

function missing(overrides = {}) {
  return installed({
    enabled: false,
    settings: {},
    readiness: { state: "unavailable", detail: "Private diagnostic" },
    installHint: "Private hint",
    installMethods: [
      installMethod("brew", false),
      installMethod("npm"),
      installMethod("curl", true, true)
    ],
    ...overrides
  })
}

function updateInfo() {
  return {
    installedVersion: "2.1.0",
    latestVersion: "3.0.0",
    updateAvailable: true,
    installOrigin: "brew",
    checkedAt: "2026-08-15T19:01:02.000Z",
    notes: "Private notes"
  }
}

function fixture(...items) {
  const f = {
    info: { kind: "local", id: "server", machineId: "machine" },
    data: { [catalog]: items },
    reads: [],
    writes: [],
    refreshes: 0,
    async get(path) {
      f.reads.push(path)
      if (!Object.hasOwn(f.data, path)) throw new Error("Private read failure")
      return structuredClone(f.data[path])
    },
    async write(method, path, body, status) {
      f.writes.push({ method, path, body, status })
      return structuredClone(await f.reply())
    },
    refresh() {
      f.refreshes++
    }
  }
  return f
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function row(page, title) {
  const result = rows(page).find((entry) => entry.title === title)
  assert.ok(result, "Missing row " + title)
  return result
}

function actions(page) {
  return [...(page.actions ?? []), ...rows(page).flatMap((entry) => entry.actions ?? [])]
}

function action(page, title) {
  const result = actions(page).find((entry) => entry.title === title)
  assert.ok(result, "Missing action " + title)
  return result
}

function open(page, title = "Claude Code") {
  return row(page, title)
    .actions.find((choice) => choice.title === "Details")
    .run({})
}

function privateDataAbsent(...pages) {
  for (const page of pages) {
    assert.doesNotMatch(JSON.stringify(page), /private|claude-code|sign.in|https?:|\/Applications/i)
    for (const item of actions(page)) {
      assert.notEqual(typeof item.run === "function", typeof item.change === "function")
    }
  }
}

function syncEntry(key, value) {
  return { key, value, timestamp: { wallMs: 10, counter: 0, deviceId: "server" } }
}

test("read-only navigation uses only this server's synced reports and never grants a change", async () => {
  const f = fixture()
  delete f.write
  f.data["sync/harnesses"] = {
    namespace: "harnesses",
    entries: [
      syncEntry("claude-code", { name: "Claude Code", enabled: true, installed: true }),
      syncEntry("pi", { enabled: false, installed: false, uninstall: true })
    ]
  }
  const report = {
    id: "claude-code",
    name: "Claude Code",
    state: "signInRequired",
    reason: "Private error",
    version: "2.1.0",
    installed: true,
    symbolName: "sparkle",
    authRequired: true,
    needsSignIn: true,
    canUninstall: true
  }
  f.data["sync/harness-readiness"] = {
    namespace: "harness-readiness",
    entries: [
      syncEntry("machine", {
        harnesses: [{ ...report, state: "ready", name: "Private remote", version: "9.0" }]
      }),
      syncEntry("server", { harnesses: [report] })
    ]
  }
  const page = await harnessesPanel(f)
  const detail = await open(page)
  assert.equal(rows(page).length, 1)
  assert.equal(row(detail, "Status").value, "Needs attention")
  assert.equal(row(detail, "Version").value, "2.1.0")
  assert.equal(row(detail, "Enabled").value, "Yes")
  report.state = "ready"
  report.needsSignIn = false
  const refreshed = await action(detail, "Refresh").run({})
  assert.equal(row(refreshed, "Status").value, "Ready")
  const back = await refreshed.back()
  for (const view of [page, detail, refreshed, back])
    assert.ok(actions(view).every((choice) => choice.run))
  assert.deepEqual(new Set(f.reads), new Set(["sync/harnesses", "sync/harness-readiness"]))
  privateDataAbsent(page, detail, refreshed, back)
})

test("a saved preference remains on when the harness is not usable, and PATCH writes only the selected value", async () => {
  const item = installed({
    enabled: false,
    auth: {
      state: "unauthenticated",
      accounts: [],
      loginMethods: [],
      supportsMultipleAccounts: false,
      detail: "Private diagnostic"
    }
  })
  const f = fixture(item)
  const page = await harnessesPanel(f)
  const detail = await open(page)
  assert.equal(row(detail, "Status").value, "Needs attention")
  assert.equal(row(detail, "Enabled").checked, true)
  assert.deepEqual(f.writes, [])
  privateDataAbsent(page, detail)

  f.reply = () => {
    item.desiredEnabled = false
    item.settings.global.enabled = false
    return item
  }
  const updated = await action(detail, "Disable").change({ id: "pi", enabled: "true" })
  assert.equal(row(updated, "Enabled").checked, false)
  assert.match(action(updated, "Enable").confirm, /synced/)
  assert.match(row(await updated.back(), "Claude Code").detail, /Disabled/)
  assert.deepEqual(f.writes, [
    { method: "PATCH", path: "harnesses/claude-code", body: { enabled: false }, status: 200 }
  ])
  assert.equal(f.refreshes, 1)
})

test("a detected harness without a saved installation must be added before disabling it", async () => {
  const f = fixture(installed({ settings: {} }))
  const detail = await open(await harnessesPanel(f))
  assert.ok(!actions(detail).some((choice) => choice.title === "Disable"))
  const add = action(detail, "Add to Settings")
  assert.match(add.confirm, /install/)
  f.reply = () => {
    f.data[catalog] = [installed()]
    return installed()
  }
  assert.equal(row(await add.change({}), "Enabled").checked, true)
  assert.deepEqual(f.writes[0].body, { enabled: true })
})

test("losing a saved installation while the switch is visible prevents a destructive disable", async () => {
  const item = installed()
  const f = fixture(item)
  const detail = await open(await harnessesPanel(f))
  item.settings = {}
  await assert.rejects(action(detail, "Disable").change({}), /changed/)
  assert.deepEqual(f.writes, [])
})

test("the switch confirms the returned harness identity and desired state before claiming success", async () => {
  const disabled = {
    enabled: false,
    desiredEnabled: false,
    settings: { global: { enabled: false, installed: true } }
  }
  for (const receipt of [installed({ id: "pi" }), installed(disabled)]) {
    const f = fixture(installed(disabled))
    f.reply = () => receipt
    const detail = await open(await harnessesPanel(f))
    await assert.rejects(action(detail, "Enable").change({}), /confirm the preference/)
    assert.deepEqual(f.writes, [
      { method: "PATCH", path: "harnesses/claude-code", body: { enabled: true }, status: 200 }
    ])
    assert.equal(f.refreshes, 1)
  }
})

test("install uses the confirmed available method and shows progress without exposing installer data", async () => {
  const item = missing({
    lifecycle: { phase: "failed", failedPhase: "installing", error: "Private error" }
  })
  const f = fixture(item)
  const page = await harnessesPanel(f)
  const detail = await open(page)
  assert.match(row(page, "Claude Code").detail, /Installation failed/)
  const options = detail.groups.find((group) => group.title === "Installation").rows
  assert.deepEqual(
    options.map((option) => option.title),
    ["Installer script", "npm"]
  )
  assert.equal(options[0].value, "Recommended")
  const retry = options[1].actions[0]
  assert.equal(retry.title, "Try Again")
  assert.match(retry.confirm, /Claude Code.*npm.*synced/)
  assert.deepEqual(f.writes, [])
  f.reply = () => {
    item.lifecycle = { phase: "installing", methodId: "npm", terminalId: "Private terminal" }
    return { accepted: true, terminalId: "Private terminal" }
  }
  const busy = await retry.change({ methodId: "brew", path: "other" })
  assert.deepEqual(f.writes, [
    {
      method: "POST",
      path: "harnesses/claude-code/install",
      body: { methodId: "npm" },
      status: 202
    }
  ])
  assert.equal(row(busy, "Status").value, "Installing…")
  assert.equal(row(busy, "Method").value, "npm")
  assert.ok(actions(busy).every((choice) => choice.run))
  await assert.rejects(retry.change({}), /Refresh/)
  assert.equal(f.writes.length, 1)
  privateDataAbsent(page, detail, busy)
})

test("unavailable, ambiguous and unsupported methods cannot start an installation", async () => {
  const item = missing({
    installMethods: [
      installMethod("brew", false),
      installMethod("uv"),
      installMethod("uv"),
      installMethod("other"),
      { ...installMethod("curl"), id: "npm" }
    ]
  })
  const detail = await open(await harnessesPanel(fixture(item)))
  assert.ok(row(detail, "No supported installer available"))
  assert.ok(actions(detail).every((choice) => choice.run))
  privateDataAbsent(detail)
})

test("changed identity, readiness, lifecycle or installation options invalidate consent before writing", async () => {
  for (const replace of [
    (f) => {
      f.info.machineId = "changed"
    },
    (f) => {
      f.data[catalog] = []
    },
    (f) => {
      f.data[catalog].push(missing({ id: "CLAUDE-CODE" }))
    },
    (f) => {
      f.data[catalog][0].source = "custom"
    },
    (f) => {
      f.data[catalog][0].name = "Different"
    },
    (f) => {
      f.data[catalog][0] = installed()
    },
    (f) => {
      f.data[catalog][0].lifecycle = { phase: "uninstalling" }
    },
    (f) => {
      f.data[catalog][0].installMethods[1].available = false
    },
    (f) => {
      f.data[catalog][0].installMethods[1].command = "Changed installer"
    }
  ]) {
    const f = fixture(missing())
    const install = row(await open(await harnessesPanel(f)), "npm").actions[0]
    replace(f)
    await assert.rejects(install.change({}), /changed|load harnesses/)
    assert.deepEqual(f.writes, [])
    assert.equal(f.refreshes, 0)
  }
})

test("rescan discovers installed harnesses and update checks consume the returned catalog", async () => {
  const f = fixture()
  const empty = await harnessesPanel(f)
  assert.ok(row(empty, "No harnesses found"))
  const items = [
    installed(),
    installed({ id: "pi", name: "Pi" }),
    missing({ id: "gemini", name: "Gemini CLI" })
  ]
  f.reply = () => items
  const scan = await action(empty, "Rescan").change({})
  assert.equal(rows(scan).length, 3)
  f.reply = () => [installed({ updateInfo: updateInfo() }), ...items.slice(1)]
  const checked = await action(scan, "Check for Updates").change({})
  assert.match(row(checked, "Claude Code").detail, /Update available/)
  const detail = await open(checked)
  assert.equal(row(detail, "Installed via").value, "Homebrew")
  assert.equal(row(detail, "Last checked").value, "2026-08-15")
  const single = await action(detail, "Check for Updates").change({})
  assert.equal(row(single, "Update available").value, "3.0.0")
  assert.deepEqual(f.writes, [
    { method: "POST", path: "harnesses/rescan", body: {}, status: 200 },
    {
      method: "POST",
      path: "harnesses/check-updates",
      body: { harnessIds: ["claude-code", "pi"] },
      status: 200
    },
    {
      method: "POST",
      path: "harnesses/check-updates",
      body: { harnessIds: ["claude-code"] },
      status: 200
    }
  ])
  assert.equal(f.refreshes, 3)
  privateDataAbsent(checked, detail, single)
})

test("an update checks the binary and target version, then reports the active operation", async () => {
  const item = installed({ updateInfo: updateInfo() })
  const f = fixture(item)
  const detail = await open(await harnessesPanel(f))
  const update = action(detail, "Update")
  assert.match(update.confirm, /major.*3\.0\.0.*pause/)
  item.updateInfo.latestVersion = "3.1.0"
  await assert.rejects(update.change({}), /changed/)
  item.updateInfo.latestVersion = "3.0.0"
  item.readiness.path = "/private/other"
  await assert.rejects(update.change({}), /changed/)
  assert.deepEqual(f.writes, [])
  const current = await action(detail, "Refresh").run({})
  f.reply = () => {
    item.lifecycle = { phase: "updating", targetVersion: "3.0.0" }
    return { accepted: true, queued: false, lifecycle: item.lifecycle }
  }
  const progress = await action(current, "Update").change({})
  assert.equal(row(progress, "Target version").value, "3.0.0")
  assert.ok(actions(progress).every((choice) => choice.run))
  assert.deepEqual(f.writes, [
    { method: "POST", path: "harnesses/claude-code/update", body: {}, status: 202 }
  ])
  privateDataAbsent(detail, progress)
})

test("stale update metadata and bundled binaries do not offer a direct CLI update", async () => {
  for (const readiness of [
    { state: "ready", version: "2.2.0", path: "/private/bin/claude" },
    { state: "ready", version: "2.1.0", path: "/Applications/Codex.app/Contents/Resources/codex" }
  ]) {
    const item = installed({ id: "codex", name: "Codex", readiness, updateInfo: updateInfo() })
    const detail = await open(await harnessesPanel(fixture(item)), "Codex")
    assert.ok(action(detail, "Check for Updates"))
    assert.ok(!actions(detail).some((choice) => choice.title === "Update"))
    privateDataAbsent(detail)
  }
})

test("a bundled desktop app is optional and replacement requires the same app and versions", async () => {
  const item = installed({ id: "codex", name: "Codex" })
  const f = fixture(item)
  const page = await harnessesPanel(f)
  assert.deepEqual(f.reads, [catalog])
  const detail = await open(page, "Codex")
  assert.ok(!actions(detail).some((choice) => choice.title === "Update App"))
  f.data[bundled] = {
    appName: "ChatGPT",
    bundlePath: "/Applications/ChatGPT.app",
    installedVersion: "1.0",
    latestVersion: "2.0",
    updateAvailable: true
  }
  const appPage = await action(detail, "Refresh").run({})
  const update = action(appPage, "Update App")
  assert.match(update.confirm, /Replace ChatGPT.*2\.0/)
  f.data[bundled].bundlePath = "/private/Applications/ChatGPT.app"
  await assert.rejects(update.change({}), /changed/)
  assert.deepEqual(f.writes, [])
  const current = await action(appPage, "Refresh").run({})
  f.reply = () => {
    item.lifecycle = { phase: "updating" }
    return { accepted: true }
  }
  const progress = await action(current, "Update App").change({})
  assert.equal(row(progress, "Operation").value, "Updating…")
  assert.deepEqual(f.writes, [
    { method: "POST", path: "harnesses/codex/bundled-app/update", body: {}, status: 202 }
  ])
  privateDataAbsent(detail, appPage, current, progress)
})

test("a lost or invalid receipt invalidates the model and never reports success or retries", async () => {
  for (const reply of [
    () => {
      throw new Error("Private failure")
    },
    () => ({ accepted: false })
  ]) {
    const f = fixture(missing())
    f.reply = reply
    const install = action(await open(await harnessesPanel(f)), "Install")
    await assert.rejects(install.change({}), /^Error: Couldn’t confirm/)
    assert.equal(f.refreshes, 1)
    assert.equal(f.writes.length, 1)
  }
})

test("an accepted install with a delayed lifecycle report waits for refresh before offering more changes", async () => {
  const f = fixture(missing())
  f.reply = () => ({ accepted: true, terminalId: "Private terminal" })
  const detail = await open(await harnessesPanel(f))
  const pending = await action(detail, "Install").change({})
  assert.match(pending.note, /Installation requested/)
  assert.ok(actions(pending).every((choice) => choice.run))
  f.data[catalog] = [installed()]
  const ready = await action(pending, "Refresh").run({})
  assert.equal(row(ready, "Status").value, "Ready")
  assert.equal(row(ready, "Enabled").checked, true)
  assert.equal(f.writes.length, 1)
  privateDataAbsent(pending, ready)
})

test("More and Back keep all local rows accessible within the page limits", async () => {
  const extras = Array.from({ length: 200 }, (_, i) =>
    installed({ id: "tool-" + i, name: "Tool " + i })
  )
  const first = await harnessesPanel(fixture(installed(), ...extras))
  assert.equal(rows(first).length, 200)
  assert.ok(first.actions.length <= 4)
  const more = await action(first, "More").run({})
  assert.deepEqual(
    rows(more).map((item) => item.title),
    ["Tool 199"]
  )
  assert.equal(rows(await more.back()).length, 200)
})
