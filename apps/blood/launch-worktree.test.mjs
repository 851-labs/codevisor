import assert from "node:assert/strict"
import { test } from "node:test"

import { WorktreeSetup } from "./launch-worktree.mjs"

const target = { project: "app-one", server: "local", source: "/repos/apple-pie-0021" }
const route = "projects/app-one/worktree-setups"
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const checkout = {
  projectId: "app-one",
  serverId: "local",
  name: "apple-pie-0021",
  path: "/Worktrees + Tests/app-one/apple-pie-0021",
  branch: "codevisor/apple-pie-0021",
  createdAt: "2026-04-13T17:10:00.000Z"
}

test("a running setup polls its own UUID and returns the frozen checkout", async () => {
  const { setup, calls, waits } = fixture({ read: sequence(running, completed) })
  assert.equal(setup.pending, false)

  const tree = await setup.prepare()
  const { id } = tree
  assert.match(id, uuid)
  assert.deepEqual(calls, [startCall(id), statusCall(id), statusCall(id)])
  assert.equal(waits.length, 2)
  assert.ok(waits.every((ms) => Number.isInteger(ms) && ms > 0))
  assert.equal(setup.pending, false)
  assert.deepEqual(tree, { ...checkout, id })
  assert.ok(Object.isFrozen(tree))
})

test("separate launches use distinct setup IDs even when both complete immediately", async () => {
  const first = fixture({ start: completed })
  const second = fixture({ start: completed })
  const original = await first.setup.prepare()
  const next = await second.setup.prepare()

  assert.notEqual(next.id, original.id)
  assert.deepEqual(first.calls, [startCall(original.id)])
  assert.deepEqual(second.calls, [startCall(next.id)])
})

test("a lost or unconfirmed POST is reconciled only on explicit retry", async () => {
  for (const error of [new Error("Lost reply"), http(201), http(408), http(503)]) {
    const { setup, calls, waits } = fixture({ start: sequence(error) })
    await assert.rejects(setup.prepare(), error)
    assert.equal(setup.pending, true)
    const { id } = calls[0].body
    assert.deepEqual(calls, [startCall(id)])

    assert.deepEqual(await setup.prepare(), { ...checkout, id })
    assert.equal(setup.pending, false)
    assert.deepEqual(calls, [startCall(id), statusCall(id)])
    assert.deepEqual(waits, [])
  }
})

test("a 404 while polling cannot restart a job until a retry confirms absence", async () => {
  const missing = http(404)
  const { setup, calls, waits } = fixture({
    start: sequence(running, completed),
    read: sequence(missing, missing)
  })
  await assert.rejects(setup.prepare(), missing)
  assert.equal(setup.pending, true)
  const { id } = calls[0].body
  const start = startCall(id)
  const read = statusCall(id)
  assert.deepEqual(calls, [start, read])

  const tree = await setup.prepare()
  assert.deepEqual(tree, { ...checkout, id })
  assert.equal(setup.pending, false)
  assert.equal(await setup.prepare(), tree)
  assert.deepEqual(calls, [start, read, read, start])
  assert.equal(waits.length, 1)
})

test("an inconclusive status read keeps the same job pending without another write", async () => {
  const lost = new Error("Lost reply")
  const denied = http(403)
  const { setup, calls } = fixture({
    start: sequence(lost),
    read: sequence(denied, () => null, running, completed)
  })
  await assert.rejects(setup.prepare(), lost)
  await assert.rejects(setup.prepare(), denied)
  assert.equal(setup.pending, true)
  await assert.rejects(setup.prepare(), /Invalid worktree setup status/)
  assert.equal(setup.pending, true)

  const { id } = calls[0].body
  assert.deepEqual(await setup.prepare(), { ...checkout, id })
  const read = statusCall(id)
  assert.deepEqual(calls, [startCall(id), read, read, read, read])
})

test("retry renews the poll budget and accepts completion on its last read", async () => {
  const polls = 60
  const budget = Array(polls).fill(running)
  const { setup, calls, waits } = fixture({ read: sequence(...budget, ...budget, completed) })
  await assert.rejects(setup.prepare(), /still running/)
  assert.equal(setup.pending, true)
  assert.equal(waits.length, polls)
  assert.equal(calls.length, polls + 1)

  const { id } = calls[0].body
  assert.deepEqual(await setup.prepare(), { ...checkout, id })
  assert.equal(setup.pending, false)
  assert.equal(waits.length, 2 * polls)
  assert.deepEqual(calls.slice(1), Array(2 * polls + 1).fill(statusCall(id)))
})

test("a rejected POST ends setup without falling back to synchronous creation", async () => {
  for (const status of [400, 404, 422]) {
    const rejected = http(status)
    const { setup, calls } = fixture({ start: sequence(rejected) })
    await assert.rejects(setup.prepare(), rejected)
    assert.equal(setup.pending, false)
    await assert.rejects(setup.prepare(), rejected)
    assert.deepEqual(calls, [startCall(calls[0].body.id)])
  }
})

test("a matching failure from the job is final", async () => {
  const { setup, calls } = fixture({
    read: (worktreeId) => ({ worktreeId, state: "failed", message: "Hook failed" })
  })
  await assert.rejects(setup.prepare(), /Worktree setup failed/)
  assert.equal(setup.pending, false)
  await assert.rejects(setup.prepare(), /Worktree setup failed/)
  assert.equal(calls.length, 2)
})

test("foreign or malformed status replies cannot settle the job or authorize polling", async () => {
  for (const start of [
    () => running("other"),
    (id) => ({ ...completed(id), worktreeId: "other" }),
    () => ({ worktreeId: "other", state: "failed", message: "Hook failed" }),
    (worktreeId) => ({ worktreeId, state: "started" }),
    (worktreeId) => ({ worktreeId, state: "completed" }),
    (worktreeId) => ({ worktreeId, state: "failed", message: 42 }),
    (id) => ({ ...running(id), worktree: completed(id).worktree }),
    (id) => ({ ...completed(id), message: "Unexpected" }),
    (id) => ({ ...completed(id), state: "failed", message: "Hook failed" })
  ]) {
    const { setup, calls, waits } = fixture({ start })
    await assert.rejects(setup.prepare(), /Invalid worktree setup status/)
    assert.equal(setup.pending, true)
    assert.equal(calls.length, 1)
    assert.deepEqual(waits, [])
  }
})

test("an unverified completion is reconciled against the original setup on retry", async () => {
  const { setup, calls } = fixture({
    start: (worktreeId) => ({ worktreeId, state: "completed", worktree: null })
  })
  await assert.rejects(setup.prepare(), /Invalid worktree record/)
  assert.equal(setup.pending, true)

  const { id } = calls[0].body
  assert.deepEqual(await setup.prepare(), { ...checkout, id })
  assert.deepEqual(calls, [startCall(id), statusCall(id)])
})

test("completion requires an exact local worktree record", async () => {
  for (const change of [
    { id: "another" },
    { projectId: "APP-ONE" },
    { serverId: "LOCAL" },
    { retiredAt: checkout.createdAt },
    { createdAt: null },
    { createdAt: "2026-02-29T00:00:00Z" },
    { createdAt: "yesterday" },
    { branch: "main" },
    { branch: "codevisor/another" }
  ]) {
    await rejectCheckout(change)
  }
})

test("the path must be absolute, normalized, distinct and named for the worktree", async () => {
  for (const path of [
    target.source,
    null,
    "/",
    "trees/apple-pie-0021",
    "/trees/apple-pie-0021/",
    "/trees//apple-pie-0021",
    "/trees/./apple-pie-0021",
    "/trees/../apple-pie-0021",
    "/trees/\u0000/apple-pie-0021",
    "/trees/\ud800/apple-pie-0021",
    "/trees/different"
  ]) {
    await rejectCheckout({ path })
  }
})

test("a matching folder and branch cannot authorize an invalid server slug", async () => {
  for (const name of ["-option", "two words", "a--b", "tree.lock", "Mixed", "t".repeat(65)]) {
    await rejectCheckout({ name, path: "/trees/" + name, branch: "codevisor/" + name })
  }
})

async function rejectCheckout(change) {
  const { setup, calls } = fixture({
    read(id) {
      const result = completed(id)
      Object.assign(result.worktree, change)
      return result
    }
  })
  await assert.rejects(setup.prepare(), /(?:Invalid|Unexpected) worktree/, JSON.stringify(change))
  assert.equal(setup.pending, true)
  assert.equal(calls.length, 2)
}

function running(worktreeId) {
  return { worktreeId, state: "running" }
}

function completed(id) {
  return { worktreeId: id, state: "completed", worktree: { ...checkout, id } }
}

function http(status) {
  return Object.assign(new Error("HTTP " + status), { status })
}

function startCall(id) {
  return { method: "POST", path: route, body: { id } }
}

function statusCall(id) {
  return { method: "GET", path: route + "/" + id }
}

function sequence(...steps) {
  return (id) => {
    const step = steps.shift()
    if (step instanceof Error) throw step
    return step(id)
  }
}

function fixture({ start = running, read = completed } = {}) {
  const calls = []
  const waits = []
  const setup = new WorktreeSetup({
    ...target,
    async post(path, body) {
      calls.push({ method: "POST", path, body })
      return start(body.id)
    },
    async get(path) {
      calls.push({ method: "GET", path })
      return read(calls[0].body.id)
    },
    async wait(ms) {
      waits.push(ms)
    }
  })
  return { setup, calls, waits }
}
