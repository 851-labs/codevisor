import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import {
  click,
  finish,
  line,
  load,
  open,
  poll,
  rejected,
  route,
  start
} from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

function serviceFor(tab, observe, options = {}) {
  const page = { title: "Status", observe, ...options }
  const service = settingsService({ [tab]: () => page, skills: () => ({ title: "Skills" }) }, {})
  return { service, request: { ...open, tab } }
}

test("status reads bind to the current page, coalesce, and leave actions intact when unchanged", async () => {
  let reads = 0
  const { service, request } = serviceFor(
    "machines",
    () => {
      reads++
    },
    {
      actions: [
        { title: "Details", run: () => ({ title: "Mac", back: () => ({ title: "Machines" }) }) }
      ]
    }
  )
  const page = await load(service, request)
  assert.equal(page.watch_ms, 10000)
  const input = { watch: page.token }
  for (const extra of [
    { watch: "unknown" },
    { ...input, confirmed: true },
    { ...input, action: 2 }
  ]) {
    assert.deepEqual(service(line(extra)), rejected)
  }
  const key = start(service, input)
  assert.deepEqual(service(line(input)), rejected)
  await setImmediate()
  assert.deepEqual(poll(service, key), { ok: true, route, unchanged: true, key })
  const detail = await load(service, click(page, 1))
  assert.equal(detail.title, "Mac")
  assert.equal(detail.watch_ms, undefined)
  assert.deepEqual(service(line(input)), rejected)
  assert.equal(reads, 1)
})

test("new results replace update controls and roll active progress back to idle cadence", async () => {
  const { service, request } = serviceFor(
    "updates",
    () => ({ title: "Idle", observe: () => undefined }),
    {
      updating: true,
      actions: [{ title: "Before", run: () => assert.fail() }]
    }
  )
  const page = await load(service, request)
  assert.equal(page.watch_ms, 2000)
  const next = await load(service, { watch: page.token })
  assert.equal(next.title, "Idle")
  assert.equal(next.watch_ms, 10000)
  assert.notEqual(next.token, page.token)
  assert.deepEqual(service(line(click(page, 1))), rejected)
  assert.deepEqual(service(line({ watch: page.token })), rejected)
})

test("late observations cannot replace a newly visited page", async () => {
  const gate = Promise.withResolvers()
  const { service, request } = serviceFor("machines", () => gate.promise)
  const page = await load(service, request)
  const key = start(service, { watch: page.token })
  await setImmediate()
  const second = start(service, open)
  gate.resolve({ title: "Late" })
  const skills = await finish(service, second)
  assert.equal(skills.title, "Skills")
  assert.deepEqual(poll(service, key), rejected)
})

test("transient observation failures retain a usable refresh token without returning error text", async () => {
  let attempts = 0
  const { service, request } = serviceFor("machines", () => {
    if (!attempts++) throw new Error("private")
    return { title: "New" }
  })
  const page = await load(service, request)
  const key = start(service, { watch: page.token })
  await setImmediate()
  assert.deepEqual(poll(service, key), { ...rejected, key, reason: "unavailable" })
  assert.equal((await load(service, { watch: page.token })).title, "New")
})

test("form pages, details and unsupported tabs never advertise automatic refresh", async () => {
  for (const [tab, options] of [
    ["machines", { fields: [{ key: "name", title: "Name" }] }],
    ["updates", { back: () => ({}) }],
    ["plugins", {}]
  ]) {
    const { service, request } = serviceFor(tab, () => assert.fail(), options)
    const page = await load(service, request)
    assert.equal(page.watch_ms, undefined)
    assert.deepEqual(service(line({ watch: page.token })), rejected)
  }
})
