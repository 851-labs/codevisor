import assert from "node:assert/strict"
import { test } from "node:test"

import { cloneJob } from "./clone-job.mjs"

const url = "https://code.example/team/engine.git"
const input = { url }
const running = { phase: "running" }
const checking = { phase: "checking" }
const cancelling = { phase: "cancelling" }
const receipt = { id: "existing", repoUrl: url, locations: [{ folderPath: "/private/repo" }] }
const success = { status: 200, body: receipt }
const complete = { phase: "complete", project_page: { selected: "existing" } }

function pending(cloneId, progress) {
  return { status: 202, body: { cloneId, progress } }
}

function failure(status, code) {
  return Object.assign(new Error("private details " + url), { status, code })
}

function fixture() {
  const calls = []
  const f = {
    calls,
    get: () => ({ eventCursor: 1 }),
    submit: ({ id }) => ({ cloneId: id }),
    poll: (id) => pending(id),
    cancel: () => true,
    confirm: () => ({ selected: "existing" })
  }
  function record(method) {
    return (value) => {
      calls.push([method, value])
      return f[method](value)
    }
  }
  f.job = cloneJob({
    get: record("get"),
    submit: record("submit"),
    poll: record("poll"),
    cancel: record("cancel"),
    confirm: record("confirm")
  })
  return f
}

test("submits one UUID and verifies an adopted project against fresh navigation", async () => {
  const f = fixture()
  const baseline = { eventCursor: 10 }
  const navigation = { eventCursor: 12 }
  f.get = () => baseline
  assert.deepEqual(await f.job.start({ url: " " + url, name: " Engine " }), running)
  const { id } = f.calls[1][1]
  assert.match(id, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/)

  f.get = () => navigation
  f.poll = () => success
  assert.deepEqual(await f.job.check(), complete)
  assert.deepEqual(await f.job.stop(), complete)
  assert.deepEqual(await f.job.start(input), complete)
  assert.deepEqual(f.calls, [
    ["get", "navigation"],
    ["submit", { id, url, name: "Engine" }],
    ["poll", id],
    ["get", "navigation"],
    ["confirm", { baseline, id, url, receipt, navigation }]
  ])
})

test("no writes before valid input and a successful baseline read", async () => {
  const f = fixture()
  assert.deepEqual(await f.job.start({ url, account: "someone" }), {
    phase: "failed",
    reason: "invalid_url"
  })
  f.get = () => Promise.reject(failure(422, "cancelled"))
  assert.deepEqual(await f.job.start(input), { phase: "failed", reason: "unavailable" })
  assert.deepEqual(f.calls, [["get", "navigation"]])
})

test("recovers lost acknowledgements and uncertain polls without another write", async () => {
  const f = fixture()
  f.submit = () => Promise.reject(failure())
  assert.deepEqual(await f.job.start(input), checking)
  const { id } = f.calls[1][1]
  assert.deepEqual(await f.job.start({ url, name: "Other" }), checking)

  f.poll = () => Promise.reject(failure(404))
  assert.deepEqual(await f.job.stop(), checking)
  f.poll = () => Promise.reject(failure(503, "cancelled"))
  assert.deepEqual(await f.job.check(), checking)
  f.poll = () => Promise.reject(failure(undefined, "network"))
  assert.deepEqual(await f.job.check(), checking)
  f.poll = () => success
  assert.deepEqual(await f.job.stop(), complete)
  assert.deepEqual(f.calls.slice(0, -2), [
    ["get", "navigation"],
    ["submit", { id, url }],
    ["poll", id],
    ["poll", id],
    ["poll", id],
    ["poll", id]
  ])
})

test("a mismatched acknowledgement requires a matching poll before cancellation", async () => {
  const f = fixture()
  f.submit = () => ({ cloneId: "foreign" })
  assert.deepEqual(await f.job.start(input), checking)
  const { id } = f.calls[1][1]
  f.poll = () => pending("foreign", { stage: "copying" })
  assert.deepEqual(await f.job.stop(), checking)
  f.poll = () => ({ status: 200, body: { cloneId: id } })
  assert.deepEqual(await f.job.stop(), checking)
  f.poll = (key) => pending(key)
  assert.deepEqual(await f.job.stop(), cancelling)
  assert.deepEqual(f.calls.slice(2), [
    ["poll", id],
    ["poll", id],
    ["poll", id],
    ["cancel", id],
    ["poll", id]
  ])
})

test("retains one receipt through a disconnected read and stale confirmation", async () => {
  const f = fixture()
  await f.job.start(input)
  f.poll = () => success
  f.get = () => Promise.reject(failure())
  const unresolved = { phase: "checking", reason: "unconfirmed" }
  assert.deepEqual(await f.job.check(), unresolved)

  f.get = () => ({ eventCursor: 1 })
  f.confirm = () => Promise.reject(failure(422, "auth_failed"))
  assert.deepEqual(await f.job.check(), unresolved)
  assert.deepEqual(await f.job.start(input), unresolved)
  f.get = () => ({ eventCursor: 2 })
  f.confirm = ({ navigation, receipt: result }) => ({
    selected: result.id,
    cursor: navigation.eventCursor
  })
  assert.deepEqual(await f.job.stop(), {
    phase: "complete",
    project_page: { selected: "existing", cursor: 2 }
  })
  const methods = f.calls.map(([method]) => method)
  assert.deepEqual(methods, ["get", "submit", "poll", "get", "get", "confirm", "get", "confirm"])
})

test("only forwards known stages and bounded integer progress fields", async () => {
  const f = fixture()
  await f.job.start(input)
  const progress = {
    stage: "receiving",
    percent: 25,
    completed: 10,
    total: 40,
    bytes: 1234,
    bytesPerSecond: 0
  }
  f.poll = (id) => pending(id, { ...progress, line: url, path: "/private" })
  assert.deepEqual(await f.job.check(), { phase: "running", progress })
  f.poll = (id) =>
    pending(id, {
      stage: "checkout",
      percent: 101,
      completed: -1,
      total: Number.MAX_SAFE_INTEGER + 1,
      bytes: Infinity,
      bytesPerSecond: "5"
    })
  assert.deepEqual(await f.job.check(), { phase: "running", progress: { stage: "checkout" } })
  f.poll = (id) => pending(id, { stage: url, percent: 50 })
  assert.deepEqual(await f.job.check(), running)
})

test("cancellation stays pending until the clone confirms it", async () => {
  const f = fixture()
  await f.job.start(input)
  assert.deepEqual(await f.job.stop(), cancelling)
  f.poll = () => Promise.reject(failure(404))
  assert.deepEqual(await f.job.stop(), checking)
  f.poll = (id) => pending(id)
  assert.deepEqual(await f.job.stop(), cancelling)
  f.poll = () => Promise.reject(failure(422, "cancelled"))
  assert.deepEqual(await f.job.check(), { phase: "cancelled" })
  assert.deepEqual(await f.job.check(), { phase: "cancelled" })
  const methods = f.calls.map(([method]) => method)
  assert.deepEqual(methods, ["get", "submit", "cancel", "poll", "poll", "poll", "poll"])
})

test("late success wins over an accepted, missed or disconnected cancellation", async () => {
  for (const cancel of [
    () => true,
    () => Promise.reject(failure(404)),
    () => Promise.reject(failure())
  ]) {
    const f = fixture()
    await f.job.start(input)
    f.cancel = cancel
    f.poll = () => success
    assert.deepEqual(await f.job.stop(), complete)
  }
})

test("duplicate submission conflict never acquires the other job", async () => {
  const f = fixture()
  f.submit = () => Promise.reject(failure(409, "in_progress"))
  const conflict = { phase: "failed", reason: "in_progress" }
  assert.deepEqual(await f.job.start(input), conflict)
  assert.deepEqual(await f.job.stop(), conflict)
  assert.equal(f.calls.length, 2)
})

test("maps terminal errors by status and omits unknown codes and messages", async () => {
  for (const [status, code, reason] of [
    [400, "invalid_url", "invalid_url"],
    [409, "already_exists", "already_exists"],
    [422, "auth_failed", "auth_failed"],
    [422, "repo_not_found", "repo_not_found"],
    [422, "network", "network"],
    [422, "disk_full", "disk_full"],
    [422, url, "clone_failed"],
    [422, undefined, "clone_failed"],
    [409, "cancelled", "clone_failed"]
  ]) {
    const f = fixture()
    await f.job.start(input)
    f.poll = () => Promise.reject(failure(status, code))
    assert.deepEqual(await f.job.check(), { phase: "failed", reason })
  }
})

test("overlapping commands cannot issue requests while a submission is pending", async () => {
  const f = fixture()
  const entered = Promise.withResolvers()
  const response = Promise.withResolvers()
  f.submit = ({ id }) => {
    entered.resolve(id)
    return response.promise
  }
  const start = f.job.start(input)
  const cloneId = await entered.promise
  const blocked = await Promise.all([f.job.start(input), f.job.check(), f.job.stop()])
  response.resolve({ cloneId })
  assert.deepEqual(await start, running)
  const busy = { phase: "checking", reason: "busy" }
  assert.deepEqual(blocked, [busy, busy, busy])
  assert.equal(f.calls.length, 2)
})
