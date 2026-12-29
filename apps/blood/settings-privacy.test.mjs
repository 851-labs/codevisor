import assert from "node:assert/strict"
import test from "node:test"

import { privacyPanel } from "./settings-privacy.mjs"

const now = 1700000000000
const retention = "archivedChatRetention"
const analytics = "shareAnalytics"
const reports = "shareCrashReports"

function entry(key, value, wallMs = now - 1, counter = 0) {
  return { key, value, timestamp: { wallMs, counter, deviceId: "other-device" } }
}

function fixture(t, ...entries) {
  t.mock.timers.enable({ apis: ["Date"], now })
  const state = {
    info: { kind: "local", id: "private-server", machineId: "private-machine", version: "dev" },
    document: { namespace: "settings", entries },
    reads: [],
    writes: [],
    refreshes: 0
  }
  state.api = {
    info: { ...state.info },
    async get(path) {
      state.reads.push(path)
      if (path === "info") return structuredClone(state.info)
      if (path === "sync/settings") return structuredClone(state.document)
      throw new Error("Unexpected read")
    },
    async write(method, path, body, status) {
      state.writes.push(structuredClone({ method, path, body, status }))
      const [change] = body.entries
      const others = state.document.entries.filter((item) => item.key !== change.key)
      state.document.entries = [...others, structuredClone(change)]
      return structuredClone(state.document)
    },
    refresh() {
      state.refreshes++
    }
  }
  return state
}

function row(page, title) {
  const result = page.groups.flatMap((group) => group.rows).find((item) => item.title === title)
  assert.ok(result, title)
  return result
}

function action(page, title) {
  const actions = row(page, title).actions
  assert.equal(actions.length, 1)
  return actions[0]
}

function picker(page) {
  const open = action(page, "Delete archived chats")
  assert.equal(open.change, undefined)
  return open.run({})
}

test("visiting General and browsing retention never seeds missing or removed settings", async (t) => {
  const state = fixture(t, { ...entry(reports, null), deleted: true })
  const page = await privacyPanel(state.api)
  assert.deepEqual(
    page.groups.map((group) => group.title),
    ["Archived Chats", "Privacy"]
  )
  assert.equal(row(page, "Delete archived chats").value, "After 30 days")
  for (const item of page.groups[1].rows) {
    assert.equal(item.checked, true)
    assert.match(item.detail, /default/)
  }
  const choices = await picker(page)
  assert.equal(row(choices, "After 30 days").actions, undefined)
  assert.equal(action(choices, "After 90 days").confirm, undefined)
  assert.equal(action(choices, "Never").confirm, undefined)
  assert.match(action(choices, "After 7 days").confirm, /7 days/)
  state.document.entries.push(entry(retention, "never"))
  const back = await choices.back()
  assert.equal(row(back, "Delete archived chats").value, "Never")
  assert.deepEqual(state.reads, ["sync/settings", "sync/settings"])
  assert.deepEqual(state.writes, [])
  assert.equal(state.refreshes, 0)
})

test("read-only General shows saved values and the Mac fallback for unknown retention", async (t) => {
  const state = fixture(
    t,
    entry(retention, "future-value"),
    entry(analytics, false),
    entry(reports, true)
  )
  const page = await privacyPanel({ ...state.api, write: undefined })
  assert.equal(row(page, "Delete archived chats").value, "After 30 days")
  assert.equal(row(page, "Share usage analytics").value, "Off")
  assert.equal(row(page, "Send crash and error reports").value, "On")
  assert.ok(page.groups.every((group) => group.rows.every((item) => !item.actions)))
  assert.doesNotMatch(JSON.stringify(page), /private-|other-device|future-value/)
})

test("shorter retention requires confirmation and advances the whole settings clock", async (t) => {
  const state = fixture(t, entry(retention, "never"))
  const choices = await picker(await privacyPanel(state.api))
  for (const title of ["After 7 days", "After 30 days", "After 90 days"]) {
    const select = action(choices, title)
    assert.equal(select.destructive, true)
    assert.match(select.confirm, /permanently deleted/)
  }
  state.document.entries.push(
    { ...entry("removed", null, now + 5, 8), deleted: true },
    entry(analytics, false, now + 5, 3),
    entry("older", "private-data", now + 1, 20)
  )
  const saved = await action(choices, "After 90 days").change({ value: "7-days", key: reports })
  const { deviceId } = state.writes[0].body.entries[0].timestamp
  assert.match(deviceId, /^[a-f0-9-]{36}$/)
  const timestamp = { wallMs: now + 5, counter: 9, deviceId }
  assert.deepEqual(state.writes, [
    {
      method: "PUT",
      path: "sync/settings",
      status: 200,
      body: { entries: [{ key: retention, value: "90-days", timestamp }] }
    }
  ])
  assert.equal(state.refreshes, 1)
  assert.equal(row(saved, "Delete archived chats").value, "After 90 days")
  assert.equal(row(saved, "Share usage analytics").checked, false)
  assert.doesNotMatch(JSON.stringify(saved), /private-|other-device|90-days|sync\//)
  const extended = await action(await picker(saved), "Never").change({})
  assert.equal(state.writes[1].body.entries[0].value, "never")
  assert.equal(row(extended, "Delete archived chats").value, "Never")
})

test("switches write independent booleans and reflect the verified result on reopening", async (t) => {
  const state = fixture(t, entry(reports, false))
  const page = await privacyPanel(state.api)
  const disable = action(page, "Share usage analytics")
  assert.equal(disable.run, undefined)
  const optedOut = await disable.change({ key: reports, value: "true" })
  assert.equal(row(optedOut, "Share usage analytics").checked, false)
  const enable = action(optedOut, "Send crash and error reports")
  assert.match(enable.confirm, /every computer/)
  const updated = await enable.change({})
  assert.equal(row(updated, "Send crash and error reports").checked, true)
  const reopened = await privacyPanel(state.api)
  assert.equal(row(reopened, "Share usage analytics").checked, false)
  assert.equal(row(reopened, "Send crash and error reports").checked, true)
  const deviceId = state.writes[0].body.entries[0].timestamp.deviceId
  const bodies = state.writes.map((request) => request.body)
  assert.deepEqual(bodies, [
    {
      entries: [{ key: analytics, value: false, timestamp: { deviceId, wallMs: now, counter: 0 } }]
    },
    { entries: [{ key: reports, value: true, timestamp: { deviceId, wallMs: now, counter: 1 } }] }
  ])
  assert.equal(state.refreshes, 2)
})

test("a replacement machine or a newer revision invalidates a pending retention choice", async (t) => {
  const state = fixture(t, entry(retention, "90-days"))
  const choices = await picker(await privacyPanel(state.api))
  const select = action(choices, "After 7 days")
  state.info.machineId = "replacement"
  await assert.rejects(select.change({}), /Reload General/)
  state.info.machineId = state.api.info.machineId
  state.document.entries[0].timestamp.counter++
  await assert.rejects(select.change({}), /Reload General/)
  assert.deepEqual(state.writes, [])
  assert.equal(state.refreshes, 0)
})

test("a stale switch cannot overwrite a removed privacy choice", async (t) => {
  const state = fixture(t, entry(analytics, false))
  const page = await privacyPanel(state.api)
  const enable = action(page, "Share usage analytics")
  state.document.entries[0] = { ...entry(analytics, null, now), deleted: true }
  await assert.rejects(enable.change({}), /Reload General/)
  assert.deepEqual(state.writes, [])
})

test("an exhausted sync clock prevents a write with an imprecise timestamp", async (t) => {
  const state = fixture(t, entry("other", true, now, Number.MAX_SAFE_INTEGER))
  const page = await privacyPanel(state.api)
  await assert.rejects(action(page, "Share usage analytics").change({}), /clock/)
  assert.deepEqual(state.writes, [])
})

test("a second selection cannot race an in-flight save", async (t) => {
  const state = fixture(t)
  const choices = await picker(await privacyPanel(state.api))
  const first = action(choices, "After 7 days").change({})
  await assert.rejects(action(choices, "Never").change({}), /in progress/)
  await first
  assert.equal(state.writes.length, 1)
})

test("invalid documents show a safe read-only retry without inventing choices", async (t) => {
  const state = fixture(t, entry(analytics, true), entry(analytics, false))
  const page = await privacyPanel(state.api)
  const [retry] = page.groups[0].rows[0].actions
  assert.equal(retry.change, undefined)
  assert.doesNotMatch(JSON.stringify(page), /other-device|shareAnalytics/)
  state.document.entries = [entry(analytics, false)]
  assert.equal(row(await retry.run({}), "Share usage analytics").checked, false)
  assert.deepEqual(state.writes, [])
})

for (const failure of ["transport", "merge", "readback"]) {
  test(`a failed ${failure} does not report success or leak server details`, async (t) => {
    const state = fixture(t, entry(retention, "never"))
    const { write } = state.api
    state.api.write = async (...args) => {
      const merged = await write(...args)
      if (failure === "transport") throw new Error("private-data")
      if (failure === "merge") merged.entries[0].timestamp.deviceId = "other-writer"
      if (failure === "readback") state.document.entries = []
      return merged
    }
    const choices = await picker(await privacyPanel(state.api))
    await assert.rejects(action(choices, "After 30 days").change({}), (error) => {
      assert.match(error.message, /confirm/)
      assert.doesNotMatch(error.message, /private-|other-writer/)
      return true
    })
    assert.equal(state.writes.length, 1)
    assert.equal(state.refreshes, 1)
  })
}
