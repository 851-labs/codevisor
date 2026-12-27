import assert from "node:assert/strict"
import { test } from "node:test"

import { discoverModels } from "./discovery.mjs"

test("refresh discards late results and rechecks an empty model catalog", async () => {
  const older = Promise.withResolvers()
  const empty = Promise.withResolvers()
  const newer = Promise.withResolvers()
  const calls = [older, empty, newer]
  const lookup = discoverModels(() => calls.shift().promise)
  lookup.refresh()
  empty.resolve([])
  await empty.promise
  assert.deepEqual(lookup().catalog, [])
  lookup.refresh()
  older.resolve([{ id: "old" }])
  await older.promise
  assert.equal(lookup().waiting, true)
  newer.resolve([{ id: "new" }])
  await newer.promise
  assert.deepEqual(lookup().catalog, [{ id: "new" }])
})

test("catalog discovery never holds up the initial window or starts a second inspection", async () => {
  let calls = 0
  const ready = Promise.withResolvers()
  const lookup = discoverModels(() => {
    calls++
    return ready.promise
  })
  assert.equal(lookup().waiting, true)
  assert.equal(lookup().waiting, true)
  assert.equal(calls, 1)
  const catalog = [{ id: "one", name: "Local" }]
  ready.resolve(catalog)
  await ready.promise
  assert.deepEqual(lookup(), { route: "@models", ok: true, catalog })
  assert.equal(calls, 1)
})

test("failed model discovery reports once and can be retried without relaunching", async () => {
  let calls = 0
  const lookup = discoverModels(async () => {
    if (++calls === 1) throw new Error("unavailable")
    return []
  })
  await Promise.resolve()
  assert.deepEqual(lookup(), { route: "@models", ok: false })
  assert.equal(lookup().waiting, true)
  await Promise.resolve()
  assert.deepEqual(lookup(), { route: "@models", ok: true, catalog: [] })
  assert.equal(calls, 2)
})
