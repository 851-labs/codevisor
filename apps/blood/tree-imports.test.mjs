import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { treeImports } from "./tree-imports.mjs"

const start = "@import-entries"
const poll = "@import-progress"
const cancel = "@cancel-import"
const packet = JSON.stringify({ ticket: 7 })
const denied = (route) => ({ route, ok: false })

function session() {
  const stop = new AbortController()
  const imports = treeImports({ stop, record: { port: 0 } })
  return { ...imports, stop }
}

const unexpected = () => assert.fail()

test("missing authorization, malformed tickets and oversized packets never start an import", async () => {
  const { read, busy, upload } = session()
  assert.deepEqual(treeImports(false).read(start, packet, unexpected), denied(start))
  for (const input of [
    "{",
    "null",
    "{}",
    '{"ticket":"7"}',
    '{"ticket":0}',
    '{"ticket":0.5}',
    JSON.stringify({ ticket: 7, path: "🌸".repeat(32768) })
  ]) {
    assert.deepEqual(read(start, input, unexpected), denied(start))
  }
  assert.equal(busy(), false)
  await assert.rejects(upload({}))
  await setImmediate()
  assert.equal(busy(), false)
})

test("only the current ticket sees confirmed progress, and a completion is drained exactly once", async () => {
  const { read, busy } = session()
  const gate = Promise.withResolvers()
  const begin = async ({ ticket }, cancelled, progress) => {
    progress()
    await gate.promise
    assert.equal(cancelled(), false)
    progress()
    return { ticket, status: "imported", ok: true, count: 2 }
  }
  assert.deepEqual(read(start, packet, begin), {
    route: start,
    ok: true,
    create_ticket: 7,
    import_count: 0,
    waiting: true
  })
  assert.equal(busy(), true)
  await setImmediate()
  assert.deepEqual(read(poll, "7"), {
    route: poll,
    ok: true,
    create_ticket: 7,
    import_count: 1,
    waiting: true
  })
  for (const route of [poll, cancel])
    for (const value of ["07", "8", "7x"]) assert.deepEqual(read(route, value), denied(route))
  assert.deepEqual(read(start, packet, begin), denied(start))
  gate.resolve()
  await setImmediate()
  assert.equal(busy(), true)
  assert.deepEqual(read(start, packet, begin), denied(start))
  assert.deepEqual(read(poll, "7"), {
    route: poll,
    ok: true,
    create_ticket: 7,
    import_count: 2,
    create_status: "imported"
  })
  assert.equal(busy(), false)
  assert.deepEqual(read(poll, "7"), denied(poll))
})

test("cancellation reports verified partial progress and preserves a completed result", async () => {
  const { read, stopped } = session()
  const gate = Promise.withResolvers()
  read(start, packet, async ({ ticket }, cancelled, progress) => {
    progress()
    await gate.promise
    return { ticket, ok: false, status: cancelled() ? "unconfirmed" : "changed", count: 1 }
  })
  await setImmediate()
  assert.equal(stopped(), false)
  assert.equal(read(cancel, "7").waiting, true)
  assert.equal(stopped(), true)
  gate.resolve()
  await setImmediate()
  assert.deepEqual(read(poll, "7"), {
    route: poll,
    ok: false,
    create_ticket: 7,
    import_count: 1,
    create_status: "unconfirmed"
  })
  read(start, packet, ({ ticket }) => ({ ticket, status: "empty", count: 0, ok: false }))
  await setImmediate()
  assert.equal(read(cancel, "7").create_status, "empty")
})

test("reader shutdown aborts imports including those waiting for their first dispatch", async () => {
  const { read, stop, stopped } = session()
  let blocked
  read(start, packet, ({ ticket }, cancelled) => {
    blocked = cancelled()
    return { ticket, ok: false, status: "cancelled", count: 0 }
  })
  stop.abort()
  await setImmediate()
  assert.equal(blocked, true)
  assert.equal(stopped(), true)
  assert.equal(read(poll, "7").create_status, "cancelled")
  assert.deepEqual(
    read(start, packet, () => assert.fail()),
    denied(start)
  )
})

test("a failure, foreign result, or inconsistent count never confirms a copy or echoes sensitive details", async () => {
  const { read } = session()
  for (const begin of [
    () => {
      throw new Error("private")
    },
    async () => ({ ticket: 8, ok: false, status: "blocked", count: 0 }),
    async () => ({ ticket: 7, ok: false, status: "private", count: 0 }),
    async () => ({ ticket: 7, ok: true, status: "imported", count: 0 }),
    async () => ({ ticket: 7, ok: true, status: "imported", count: 3 }),
    async () => ({ ticket: 7, ok: true, status: "blocked", count: 0 })
  ]) {
    read(start, packet, begin)
    await setImmediate()
    assert.deepEqual(read(poll, "7"), {
      route: poll,
      ok: false,
      create_ticket: 7,
      import_count: 0,
      create_status: "unconfirmed"
    })
  }
})

test("abandoning a reader job aborts its pending source scan and releases the slot", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { read, busy } = session()
  const scan = Promise.withResolvers()
  let ended
  read(start, packet, async ({ ticket }, cancelled) => {
    await scan.promise
    ended = cancelled()
    return { ticket, ok: false, count: 0, status: "cancelled" }
  })
  await setImmediate()
  t.mock.timers.tick(59000)
  assert.equal(read(poll, "7").waiting, true)
  t.mock.timers.tick(59000)
  assert.equal(busy(), true)
  t.mock.timers.tick(1000)
  assert.equal(busy(), false)
  assert.deepEqual(read(poll, "7"), denied(poll))
  read(start, '{"ticket":8}', ({ ticket }) => ({ ticket, ok: false, count: 0, status: "empty" }))
  scan.resolve()
  await setImmediate()
  assert.equal(ended, true)
  assert.equal(read(poll, "8").create_status, "empty")
})

test("cancel and inactivity have bounded draining even while a filesystem call is stalled", async () => {
  for (const explicit of [false, true]) {
    let time = 0
    const { read, busy } = treeImports(
      { stop: new AbortController(), record: { port: 0 } },
      () => time
    )
    const gate = Promise.withResolvers()
    let stopped
    read(start, packet, async ({ ticket }, cancelled, progress, signal) => {
      if (!explicit) progress()
      stopped = signal
      await gate.promise
      return { ticket, ok: false, count: 0, status: "cancelled" }
    })
    await setImmediate()
    assert.equal(stopped.aborted, false)
    time = explicit ? 500 : 300000
    assert.equal(read(explicit ? cancel : poll, "7").waiting, true)
    assert.equal(stopped.aborted, true)
    time += 2000
    assert.equal(read(poll, "7").create_status, explicit ? "cancelled" : "unconfirmed")
    assert.equal(busy(), false)
    gate.resolve()
    await setImmediate()
    assert.deepEqual(read(poll, "7"), denied(poll))
  }
})
