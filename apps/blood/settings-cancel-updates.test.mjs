import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import {
  action,
  date,
  failure,
  finish,
  line,
  mutations,
  page,
  reports,
  start
} from "./settings-transport-fixture.mjs"
import { updatesPanel } from "./settings-updates.mjs"
import { managedClient } from "./worktree.mjs"

const title = "Stop Update"
const target = "/v1/updates/run"
const scope = "/v1/restart/drain"
const later = "2026-01-02T03:04:07.000Z"

function pausing() {
  return { state: "pausing", pausing: 2, startedAt: date, harnessIds: ["pi"] }
}

function draining() {
  return {
    state: "draining",
    remaining: 2,
    startedAt: later,
    harnessIds: ["pi"],
    pausedSessionIds: ["local-session-1", "local-session-2"],
    harnessNames: { pi: "Pi" }
  }
}

function idle() {
  return { state: "idle", pausing: 0, startedAt: later, harnessIds: [] }
}

function fixture() {
  const pages = new Map([
    ["/v1/info", { id: "local", machineId: "machine", kind: "local", version: "1.0.0" }]
  ])
  reports(pages)
  pages.set(target, pausing())
  pages.set(scope, draining())
  const reads = []
  const writes = []
  let refreshes = 0
  return {
    pages,
    reads,
    writes,
    info: pages.get("/v1/info"),
    async get(path) {
      reads.push(path)
      return structuredClone(pages.get("/v1/" + path))
    },
    async write(...args) {
      writes.push(args)
      pages.set(target, idle())
      return idle()
    },
    refresh() {
      refreshes++
    },
    get refreshes() {
      return refreshes
    }
  }
}

function cancel(panel) {
  return panel.actions.find((button) => button.title === title)
}

test("a scoped pause exposes one whole-run cancellation without session identifiers", async () => {
  const state = fixture()
  const panel = await updatesPanel(state)
  assert.equal(panel.updating, true)
  assert.deepEqual(
    panel.actions.filter((a) => a.change).map((a) => a.title),
    [title]
  )
  const stop = cancel(panel)
  assert.match(stop.confirm, /Pi/)
  assert.match(stop.confirm, /resume/)
  assert.doesNotMatch(JSON.stringify(panel), /local-session|pausedSessionIds|harnessNames/)
  const next = await stop.change()
  assert.equal(next.updating, false)
  assert.match(next.note, /cancel/i)
  assert.equal(cancel(next), undefined)
  await assert.rejects(stop.change(), /changed/)
  assert.deepEqual(state.writes, [["DELETE", "updates/run", undefined, 200]])
  assert.equal(state.refreshes, 1)
})

test("read-only, non-pausing and server-wide runs cannot cancel or inspect paused sessions", async () => {
  for (const run of [
    undefined,
    idle(),
    { ...pausing(), harnessIds: [] },
    { ...pausing(), state: "updating", currentHarnessId: "pi", pausing: 0 },
    { ...pausing(), state: "continuing", pausing: 0 }
  ]) {
    const state = fixture()
    if (run) state.pages.set(target, run)
    else delete state.write
    assert.equal(cancel(await updatesPanel(state)), undefined)
    assert.equal(state.reads.includes("restart/drain"), false)
    assert.deepEqual(state.writes, [])
  }
})

test("partial or invalid scopes cannot cancel, including installs missing from the local report", async () => {
  for (const patch of [
    { state: "drained" },
    { remaining: -1 },
    { startedAt: "invalid" },
    { harnessIds: undefined },
    { harnessIds: [] },
    { harnessIds: ["pi", "pi"] },
    { harnessIds: ["pi", "extra"] },
    { harnessIds: ["other"] }
  ]) {
    const state = fixture()
    Object.assign(state.pages.get(scope), patch)
    assert.equal(cancel(await updatesPanel(state)), undefined)
  }
  const state = fixture()
  state.pages.get(scope).harnessIds.push("other")
  state.pages.get(target).harnessIds.push("other")
  assert.equal(cancel(await updatesPanel(state)), undefined)
})

test("a replaced run or expanded pause scope invalidates a displayed confirmation", async () => {
  for (const change of [
    (s) => (s.pages.get(target).startedAt = later),
    (s) => (s.pages.get(scope).startedAt = date),
    (s) => s.pages.get(scope).harnessIds.push("other"),
    (s) => s.pages.delete(scope),
    (s) => s.pages.set(target, idle()),
    (s) => (s.info.machineId = "elsewhere"),
    (s) => s.pages.delete("/v1/sync/harness-readiness")
  ]) {
    const state = fixture()
    const stop = cancel(await updatesPanel(state))
    change(state)
    await assert.rejects(stop.change(), /changed/)
    assert.deepEqual(state.writes, [])
  }
})

test("observation withdraws cancellation when an app-wide pause takes over", async () => {
  const state = fixture()
  const panel = await updatesPanel(state)
  assert.equal(await panel.observe(), undefined)
  delete state.pages.get(scope).harnessIds
  const next = await panel.observe()
  assert.equal(next.updating, true)
  assert.equal(cancel(next), undefined)
  await assert.rejects(cancel(panel).change(), /changed/)
  assert.deepEqual(state.writes, [])
})

test("raced and uncertain cancellation results never retry automatically", async () => {
  for (const result of [
    undefined,
    {},
    { ...pausing(), state: "updating", pausing: 0 },
    { ...pausing(), startedAt: later },
    pausing()
  ]) {
    const state = fixture()
    state.write = async (...args) => {
      state.writes.push(args)
      if (!result) throw new Error("409")
      return result
    }
    const stop = cancel(await updatesPanel(state))
    await assert.rejects(stop.change(), /confirm/)
    assert.equal(state.writes.length, 1)
    assert.equal(state.refreshes, 1)
  }
})

test(
  "only a confirmed, installed cancellation sends a bodyless DELETE",
  { skip: process.platform === "win32" },
  async (t) => {
    const server = await managedServer(t, {
      routes: {
        "DELETE /v1/updates/run": (body) => {
          assert.equal(body, undefined)
          server.pages.set(target, idle())
          return { status: 200, body: idle() }
        }
      }
    })
    reports(server.pages)
    server.pages.set(target, pausing())
    server.pages.set(scope, draining())
    for (const mode of ["read-only", "interactive"]) {
      const client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const panel = await page(client.open, start("updates"))
      if (mode === "read-only") {
        assert.equal(cancel(panel), undefined)
        assert.equal(server.requests.includes("GET " + scope), false)
        continue
      }
      const change = action(panel, title)
      assert.equal(change.confirmed, true)
      assert.deepEqual(await client.open(line({ ...change, confirmed: false })), failure)
      assert.deepEqual(mutations(server), [])
      const result = await finish(client.open, change)
      assert.equal(result.ok, true, result.reason)
      assert.equal(cancel(result.panel), undefined)
      assert.deepEqual(mutations(server), ["DELETE " + target])
    }
  }
)

test("the server sorts a batch's drain scope independently of its update order", async () => {
  const state = fixture()
  const rows = state.pages.get("/v1/sync/harness-readiness").entries[0].value.harnesses
  rows.push({ ...rows[0], id: "codex", name: "Codex" })
  state.pages.get(target).harnessIds = ["pi", "codex"]
  state.pages.get(scope).harnessIds = ["codex", "pi"]
  const stop = cancel(await updatesPanel(state))
  assert.match(stop.confirm, /Pi/)
  assert.match(stop.confirm, /Pi and Codex/)
  const next = await stop.change()
  assert.equal(next.updating, false)
  assert.deepEqual(state.writes, [["DELETE", "updates/run", undefined, 200]])
})

test("a cancellation accepted during the last interruption waits for an idle readback", async () => {
  const state = fixture()
  state.write = async () => {
    state.pages.set(target, idle())
    return pausing()
  }
  const next = await cancel(await updatesPanel(state)).change()
  assert.equal(next.updating, false)
  assert.match(next.note, /cancel/i)
  const uncertain = fixture()
  uncertain.write = async () => idle()
  await assert.rejects(cancel(await updatesPanel(uncertain)).change(), /confirm/)
})
