import assert from "node:assert/strict"

import { later, sessionId } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

const info = { id: "local", name: "private machine" }
const observed = Date.parse(later)

export function fixture(t, navigation) {
  const { routes, ...view } = projectNavigation(info, navigation)
  const { get, post, take } = transport(t)
  const time = { now: observed }
  const clock = () => time.now
  const options = { navigation, info, view, routes, verifyTab, get, post, clock }
  const { poll, register, refresh: invalidate } = watchSidebar(options)

  function approve(listing) {
    const fresh = projectNavigation(info, listing)
    const row = fresh.workspaces.find((workspace) => workspace.home?.id === sessionId)
    routes.set(row.home.id, fresh.routes.get(row.home.id))
    register({ ...row, tabs: [] }, listing)
  }

  return { routes, time, approve, invalidate, ...reader(poll, take, time) }
}

function reader(poll, take, time) {
  function waiting() {
    assert.deepEqual(poll(), { route: "@sidebar", ok: true, waiting: true })
  }

  function begin() {
    waiting()
    return take("events/cursor")
  }

  async function load(cursor) {
    const probe = begin()
    await probe({ cursor })
    return take("navigation")
  }

  function expectReply(fields) {
    const wire = JSON.stringify(poll())
    assert.doesNotMatch(wire, /private|title|auth|native-thread|\/project/i)
    assert.deepEqual(JSON.parse(wire), { route: "@sidebar", ...fields })
  }

  function snapshot(through, sidebar, observedAt = time.now) {
    expectReply({ ok: true, through, sidebar, observed_ms: observedAt })
  }

  async function refresh(listing, sidebar, cursor = listing.eventCursor) {
    const reply = await load(cursor)
    await reply(listing)
    snapshot(listing.eventCursor, sidebar)
  }

  async function unchanged(through) {
    const probe = begin()
    await probe({ cursor: through })
    expectReply({ ok: true, unchanged: true, through, observed_ms: time.now })
  }

  const failed = () => expectReply({ ok: false })
  return { take, waiting, begin, load, snapshot, refresh, unchanged, failed }
}

function transport(t) {
  const reads = []
  const writes = []
  const pending = new Set()
  const requests = () => reads.map((read) => read.args)

  t.after(async () => {
    const unanswered = [...pending]
    for (const read of unanswered) read.reject(new Error("Unanswered sidebar read"))
    await Promise.allSettled(unanswered.map((read) => read.promise))
    assert.deepEqual(writes, [])
    assert.deepEqual(requests(), [])
    assert.equal(unanswered.length, 0)
  })

  function get(...args) {
    const response = Promise.withResolvers()
    pending.add(response)
    reads.push({ args, response })
    return response.promise
  }

  function take(path) {
    assert.deepEqual(requests(), [[path]])
    const { response } = reads.shift()
    const finish = () => pending.delete(response)
    const delivered = response.promise.then(finish, finish)
    return (value) => {
      if (value instanceof Error) response.reject(value)
      else response.resolve(value)
      return delivered
    }
  }

  const post = (...args) => writes.push(args)
  return { get, post, take }
}
