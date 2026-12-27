import assert from "node:assert/strict"
import { test } from "node:test"

import { harnessPanel } from "./harness-panel.mjs"

function fixture({ editable = false, failedCheck, dropReply } = {}) {
  const entry = {
    key: "garden",
    value: { name: "Garden", installed: true, enabled: true },
    timestamp: { wallMs: 12, deviceId: "host", counter: 0 }
  }
  const calls = [],
    writes = []
  let checks = 0
  const panel = harnessPanel({
    serverId: "local",
    async verify() {
      calls.push("verify")
      if (++checks === failedCheck) throw new Error("Server changed")
    },
    async get(path) {
      calls.push(path)
      if (path === "sync/harnesses")
        return { namespace: "harnesses", entries: [structuredClone(entry)] }
      assert.equal(path, "sync/harness-readiness")
      return { namespace: "harness-readiness", entries: [] }
    },
    put: editable
      ? async (path, payload) => {
          calls.push(path)
          writes.push(payload)
          if (dropReply) throw new Error("No confirmation")
          return { namespace: "harnesses", ...payload }
        }
      : undefined,
    refresh() {
      calls.push("refresh")
    }
  })
  return { ...panel, calls, writes, entry }
}

async function disable(panel) {
  const first = await panel.list("@harnesses")
  const { revision } = first.harnesses[0]
  return "@toggle:" + JSON.stringify({ id: "garden", revision, enabled: false })
}

test("the normal reader never grants a write, even to a visible harness", async () => {
  const panel = fixture()
  const rows = await panel.list("@harnesses")
  assert.deepEqual(panel.calls, ["verify", "sync/harnesses", "sync/harness-readiness", "verify"])
  assert.equal(rows.harnesses[0].revision, undefined)
  assert.equal((await panel.change(await disable(panel))).ok, false)
  assert.deepEqual(panel.writes, [])
  await panel.list("@harness-refresh")
  assert.equal(panel.calls.at(-1), "refresh")
})

test("one explicit disable verifies ownership around the write and consumes the offered revision", async () => {
  const panel = fixture({ editable: true })
  const change = await disable(panel)
  const result = await panel.change(change)
  assert.equal(result.ok, true)
  assert.equal(result.enabled, false)
  assert.equal(result.harness, "garden")
  assert.deepEqual(panel.calls.slice(4), [
    "verify",
    "sync/harnesses",
    "verify",
    "sync/harnesses",
    "verify",
    "refresh"
  ])
  assert.equal((await panel.change(change)).ok, false)
  assert.equal(panel.writes.length, 1)
  assert.deepEqual(panel.writes[0].entries[0].value, {
    name: "Garden",
    enabled: false,
    installed: true,
    uninstall: false
  })
})

test("a stale setting, changed machine or invalid target cannot authorize a preference edit", async () => {
  for (const failedCheck of [3, 4]) {
    const panel = fixture({ editable: true, failedCheck })
    assert.equal((await panel.change(await disable(panel))).ok, false)
    assert.equal(panel.writes.length, 0)
  }
  const panel = fixture({ editable: true })
  const change = await disable(panel)
  assert.equal((await panel.change(change.replace("garden", "orchard"))).ok, false)
  panel.entry.timestamp.counter++
  assert.equal((await panel.change(change)).ok, false)
  assert.equal(panel.writes.length, 0)
})

test("a lost reply leaves the result unknown and never resubmits automatically", async () => {
  const panel = fixture({ editable: true, dropReply: true })
  const change = await disable(panel)
  assert.deepEqual(await panel.change(change), { route: "@toggle", ok: false })
  assert.equal(panel.calls.at(-1), "refresh")
  assert.equal((await panel.change(change)).ok, false)
  assert.equal(panel.writes.length, 1)
})
