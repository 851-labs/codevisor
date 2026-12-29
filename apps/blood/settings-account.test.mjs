import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { accountPanel } from "./settings-account.mjs"
import { settingsService } from "./settings-service.mjs"

function fixture() {
  const info = {
    kind: "local",
    id: "hidden-server",
    machineId: "hidden-machine",
    cloudDeviceId: "hidden-device",
    version: "1.0.0",
    name: "hidden-name",
    hostname: "hidden-host",
    email: "hidden@example.invalid"
  }
  const data = {
    info: { ...info },
    cloud: {
      connected: true,
      deviceId: info.cloudDeviceId,
      state: "connected",
      managedBy: "app",
      serverUrl: "https://hidden:password@example.invalid/oauth?code=hidden-code",
      sessionToken: "hidden-session",
      credentials: { secretKey: "hidden-key" },
      user: { email: info.email, id: "hidden-user" },
      connectedAccounts: [{ providerId: "hidden-provider", accessToken: "hidden-access" }]
    }
  }
  const calls = []
  const api = {
    info,
    async get(path) {
      calls.push(path)
      if (data[path] instanceof Error) throw data[path]
      return data[path]
    },
    write() {
      calls.push("write")
    },
    refresh() {
      calls.push("refresh")
    }
  }
  return { api, data, calls }
}

function row(page, title) {
  return page.groups.flatMap((group) => group.rows).find((item) => item.title === title)
}

function privateFieldsAbsent(...pages) {
  assert.doesNotMatch(JSON.stringify(pages), /hidden|example\.invalid|https?:|oauth|password/i)
}

function reader(api) {
  const service = settingsService({ account: accountPanel }, api)
  const request = (payload) => service("@settings-panel:" + JSON.stringify(payload))
  return async (page, action = 0) => {
    const token = page?.token ?? ""
    const start = request({ tab: "account", token, action, confirmed: false, fields: [] })
    assert.equal(start.waiting, true)
    await setImmediate()
    const result = request({ task: start.key })
    assert.equal(result.ok, true)
    assert.deepEqual(result.panel.fields, [])
    privateFieldsAbsent(result.panel)
    return result.panel
  }
}

test("read-only Account opens both drill-ins and returns through the settings service", async () => {
  const { api, calls } = fixture()
  const open = reader({ get: api.get.bind(api), info: api.info })
  const page = await open()
  assert.equal(page.title, "Account")
  const machine = row(page, "This machine")
  assert.equal(machine.value, "Linked")
  const details = await open(page, machine.actions[0].id)
  assert.equal(row(details, "Relay").value, "Connected")
  assert.equal(row(details, "Managed by").value, "Codevisor app")
  assert.equal(details.back, true)

  const home = await open(details)
  const accounts = row(home, "Connected Accounts")
  assert.match(accounts.detail, /can’t show/)
  const guide = await open(home, accounts.actions[0].id)
  assert.equal(guide.title, "Connected Accounts")
  assert.match(row(guide, "View or add accounts").detail, /Settings › Account › Connected Accounts/)
  assert.equal((await open(guide)).title, "Account")
  assert.deepEqual(calls, ["cloud"])
})

test("an unlinked machine offers guidance and refresh verifies an independent Cloud login", async () => {
  const { api, calls, data } = fixture()
  const registration = data.cloud
  delete api.info.cloudDeviceId
  data.cloud = { connected: false }
  const page = await accountPanel(api)
  const machine = row(page, "This machine")
  assert.equal(machine.value, "Not linked")
  const help = await machine.actions[0].run()
  assert.match(row(help, "On Mac").detail, /sign in/)
  assert.match(row(help, "From the command line").detail, /codevisor auth login/)
  assert.match(page.groups[1].note, /sign out or delete/)

  data.cloud = { ...registration, managedBy: "external" }
  const linked = await help.back().actions[0].run()
  const updated = row(linked, "This machine")
  assert.equal(updated.value, "Linked")
  const details = await updated.actions[0].run()
  assert.equal(row(details, "Managed by").value, "External")
  privateFieldsAbsent(page, help, linked, details)
  assert.deepEqual(calls, ["cloud", "cloud", "info"])
})

test("registration alone never implies an active relay or a signed-in user", async () => {
  for (const [state, label] of [
    ["connecting", "Connecting"],
    ["reconnecting", "Reconnecting"],
    ["stopped", "Stopped"],
    ["unsupported-protocol", "Update required"],
    ["revoked", "Access revoked"],
    [undefined, "Unknown"],
    ["hidden-state", "Unknown"]
  ]) {
    const { api, data } = fixture()
    data.cloud.state = state
    data.cloud.managedBy = "hidden-manager"
    const page = await accountPanel(api)
    const machine = row(page, "This machine")
    assert.equal(machine.value, state === "revoked" ? "Access revoked" : "Linked")
    const details = await machine.actions[0].run()
    assert.equal(row(details, "Relay").value, label)
    assert.equal(row(details, "Managed by").value, "Unknown")
    assert.doesNotMatch(JSON.stringify([page, details]), /signed in/i)
    privateFieldsAbsent(page, details)
  }
})

function buttons(page) {
  const rows = page.groups.flatMap((group) => group.rows)
  return [...(page.actions ?? []), ...rows.flatMap((item) => item.actions ?? [])]
}

test("account actions stay read-only and hide unsupported fields even with write access", async () => {
  const { api, calls } = fixture()
  const home = await accountPanel(api)
  for (const button of buttons(home)) {
    assert.equal(button.change, undefined)
    const page = await button.run({})
    privateFieldsAbsent(home, page)
    for (const action of buttons(page)) assert.equal(action.change, undefined)
  }
  assert.deepEqual(calls, ["cloud", "cloud"])
})

test("unverified responses offer a safe retry instead of reporting a sign-out", async () => {
  for (const invalid of [
    new Error("hidden-error"),
    null,
    { connected: "false" },
    { connected: false, state: "connected" },
    { connected: false, deviceId: "hidden-device" },
    { connected: true },
    { connected: true, deviceId: "hidden/invalid" },
    { connected: true, deviceId: "hidden-other" }
  ]) {
    const { api, data } = fixture()
    const valid = data.cloud
    data.cloud = invalid
    const page = await accountPanel(api)
    assert.match(page.note, /Couldn’t verify/)
    assert.equal(page.actions[0].title, "Try Again")
    privateFieldsAbsent(page)
    data.cloud = valid
    const restored = await page.actions[0].run()
    assert.equal(row(restored, "This machine").value, "Linked")
  }
})

test("remote or changed local machines cannot supply account status", async () => {
  const { api, calls, data } = fixture()
  const remote = await accountPanel({ ...api, info: { ...api.info, kind: "remote" } })
  assert.match(remote.note, /Couldn’t verify/)
  assert.deepEqual(calls, [])

  data.cloud = { connected: false }
  delete data.info.cloudDeviceId
  data.info.machineId = "hidden-other"
  const changed = await accountPanel(api)
  assert.match(changed.note, /Couldn’t verify/)
  assert.deepEqual(calls, ["cloud", "info"])
  privateFieldsAbsent(remote, changed)
})

test("a change of local server during the Cloud read stops verification immediately", async () => {
  const { api, calls, data } = fixture()
  data.cloud = { connected: false }
  const pending = accountPanel(api)
  api.info.id = "hidden-replacement"
  const page = await pending
  assert.match(page.note, /Couldn’t verify/)
  assert.deepEqual(calls, ["cloud"])
  privateFieldsAbsent(page)
})
