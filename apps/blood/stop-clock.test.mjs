import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { verifiedSession } from "./conversation.mjs"
import {
  chat,
  later,
  messageId,
  mirrorTranscript,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { promptSnapshot, queueView } from "./prompt-queue.mjs"
import { startTurn } from "./queue-fixture.mjs"
import { stopActions } from "./stop-actions.mjs"

const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const changed = { route: "@stop", ok: false, reason: "changed" }

for (const outcome of ["confirmed", "lost"]) {
  test("a " + outcome + " Stop receipt starts two seconds of grace without a retry", async (t) => {
    const f = fixture(t)
    const request = await stopRequest(f)
    const reply = await applyWithHeldReceipt(f, request, outcome)
    if (outcome === "lost")
      assert.deepEqual(reply, { route: "@stop", ok: false, reason: "unconfirmed" })
    else assert.deepEqual(reply, confirmed(request))

    assert.deepEqual(await f.apply(request), changed)
    assert.deepEqual(await f.offer(), { stopping: true })
    f.time += 1_999
    stream(f)
    assert.deepEqual(await f.offer(), { stopping: true })

    f.time++
    const delayed = await f.offer()
    assert.match(delayed?.stop_ticket, uuid)
    assert.notEqual(delayed.stop_ticket, request.ticket)
    assert.deepEqual(delayed, { stop_ticket: delayed.stop_ticket, stop_delayed: true })
    assert.deepEqual(await f.apply(request), changed)
    f.time += 10_000
    assert.deepEqual(await f.offer(), delayed)
    assert.deepEqual(f.checked, [f.expected])
    assertCancels(f, 1)

    const manual = { session: sessionId, ticket: delayed.stop_ticket }
    assert.deepEqual(await f.apply(manual), confirmed(manual))
    assertCancels(f, 2)
    assert.deepEqual(await f.offer(), { stopping: true })
  })
}

test("a subsequent turn gets its own Stop during the previous turn's grace", async (t) => {
  const f = fixture(t)
  const first = await stopRequest(f)
  assert.deepEqual(await f.apply(first), confirmed(first))
  assert.deepEqual(await f.offer(), { stopping: true })

  nextTurn(f)
  const next = await stopRequest(f)
  assert.notEqual(next.ticket, first.ticket)
  assert.deepEqual(await f.apply(first), changed)
  assertCancels(f, 1)
  assert.deepEqual(await f.apply(next), confirmed(next))
  assertCancels(f, 2)
})

test("streaming keeps the ticket and accepts newer cursors at both Stop checks", async (t) => {
  const f = fixture(t)
  queuePrompt(f, "Review the tests.")
  const request = await stopRequest(f)
  stream(f)
  assert.deepEqual(await f.offer(), { stop_ticket: request.ticket })

  stream(f)
  const page = f.detail.eventCursor
  const listing = f.navigation.eventCursor
  f.beforeWrite = () => stream(f)
  assert.deepEqual(await f.apply(request), confirmed(request))
  assert.deepEqual(f.verified, [
    [sessionId, listing, page],
    [sessionId, listing + 2, page + 1]
  ])
  assertCancels(f, 1)
})

for (const [change, update] of [
  ["the session cursor regressing", (f) => f.detail.eventCursor--],
  ["the navigation cursor regressing", (f) => f.navigation.eventCursor--],
  ["a replacement checkout at the same path", replaceCheckout],
  ["a queued prompt edit", (f) => queuePrompt(f, "Review only the parser.")],
  ["a different account", (f) => setSession(f, { harnessAccountId: "another-account" })]
]) {
  test("Stop blocks " + change + " before dispatch without starting grace", async (t) => {
    const f = fixture(t)
    queuePrompt(f, "Review the changes.")
    const request = await stopRequest(f)
    stream(f)
    f.beforeWrite = () => update(f)

    assert.deepEqual(await f.apply(request), changed)
    assert.equal(f.attempts, 1)
    assert.equal(f.verified.length, 2)
    assert.deepEqual(f.writes, [])
    const fresh = await stopRequest(f)
    assert.notEqual(fresh.ticket, request.ticket)
  })
}

test("Claude Code needs no picker fields but Stop still binds the account", async (t) => {
  const f = fixture(t)
  setSession(f, { harnessId: "claude-code" })
  delete f.navigation.sessions[0].configSelections
  delete f.detail.session.configSelections
  f.detail.stateUpdates = []

  const original = await stopRequest(f)
  setSession(f, { harnessAccountId: "second-account" })
  assert.deepEqual(await f.apply(original), changed)
  assert.equal(f.verified.length, 1)
  assert.equal(f.attempts, 0)

  f.detail.session.harnessAccountId = "third-account"
  assert.equal(await f.offer(), undefined)
  setSession(f, { harnessAccountId: "third-account" })
  const fresh = await stopRequest(f)
  assert.notEqual(fresh.ticket, original.ticket)
  assert.deepEqual(await f.apply(fresh), confirmed(fresh))
  assertCancels(f, 1)
})

function fixture(t) {
  const f = {
    ...runningChat(t),
    time: 0,
    queue: [],
    checked: [],
    verified: [],
    attempts: 0,
    writes: [],
    receive: () => ({ cancelled: true })
  }
  const route = f.expected
  const delivery = new Delivery({})
  const snapshot = () =>
    structuredClone({ navigation: f.navigation, page: f.detail, queue: f.queue })
  const stops = stopActions({
    routes: new Map([[sessionId, route]]),
    delivery,
    now: () => f.time,
    check(owner) {
      f.checked.push(owner)
      return snapshot()
    },
    verify(owner, navigation, page) {
      const session = verifiedSession(owner, page)
      f.verified.push([session.id, navigation.eventCursor, page.eventCursor])
    },
    write(method, path, body, validate) {
      f.attempts++
      f.beforeWrite?.()
      const { page, ...fresh } = snapshot()
      validate(page, fresh)
      f.writes.push({ method, path, body })
      return f.receive()
    }
  })

  async function offer() {
    const { navigation, page, queue } = snapshot()
    const rows = promptSnapshot(page, queue)
    const visible = queueView(rows)
    await delivery.reconcile(route, page, undefined, rows, visible.prompts)
    return stops.offer(route, navigation, page, rows, visible)
  }
  f.offer = offer
  f.apply = stops.apply
  return f
}

function runningChat(t) {
  const folder = mkdtempSync(join(tmpdir(), "blood-stop-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(realpathSync.native(folder), "checkout")
  mkdirSync(root)

  const page = chat(root)
  startTurn(page)
  const answer = page.detail.items.at(-1)
  answer.turnId = "4ce0d794-53ae-4604-a725-0123573b59f8"
  answer.messageId = "281c244a-73ae-40ba-b58b-6dff19237750"
  mirrorTranscript(page.detail)
  return page
}

async function applyWithHeldReceipt(f, request, outcome) {
  const dispatched = Promise.withResolvers()
  const release = Promise.withResolvers()
  const receive = f.receive
  f.receive = async () => {
    dispatched.resolve()
    await release.promise
    if (outcome === "lost") throw new Error("Lost receipt")
    return receive()
  }

  const pending = f.apply(request)
  let reply
  try {
    await Promise.race([dispatched.promise, pending])
    assertCancels(f, 1)
    f.time += 3_000
    assert.equal(await f.offer(), undefined)
  } finally {
    release.resolve()
    reply = await pending
    f.receive = receive
  }
  return reply
}

async function stopRequest(f) {
  const offer = await f.offer()
  assert.match(offer?.stop_ticket, uuid)
  assert.deepEqual(offer, { stop_ticket: offer.stop_ticket })
  return { session: sessionId, ticket: offer.stop_ticket }
}

function confirmed({ ticket }) {
  return { route: "@stop", ok: true, ticket }
}

function assertCancels(f, count) {
  assert.equal(f.attempts, count)
  assert.equal(f.writes.length, count)
  const ids = new Set()
  for (const write of f.writes) {
    const { clientActionId } = write.body
    assert.match(clientActionId, uuid)
    assert.deepEqual(write, {
      method: "POST",
      path: "sessions/" + sessionId + "/cancel",
      body: { clientActionId }
    })
    ids.add(clientActionId)
  }
  assert.equal(ids.size, count)
}

function stream({ navigation, detail }) {
  const answer = detail.items.at(-1)
  answer.text += " more"
  answer.revision++
  detail.eventCursor++
  navigation.eventCursor += 2
  mirrorTranscript(detail)
}

function replaceCheckout({ expected: { root } }) {
  renameSync(root, root + "-previous")
  mkdirSync(root)
}

function queuePrompt(f, text) {
  f.queue = [{ id: messageId, sessionId, text, createdAt: later, updatedAt: later }]
  f.detail.promptQueue = structuredClone(f.queue)
}

function nextTurn(f) {
  const [prompt, answer] = f.detail.items
  const user = {
    ...prompt,
    id: "48602cef-6d70-49b5-97d7-7c3599f4083d",
    messageId,
    text: "Check again.",
    sequence: 3,
    createdAt: later
  }
  const next = {
    ...answer,
    id: "78c41ae1-e8e1-4ab8-9d88-3c5c1801689f",
    messageId: "e627cf26-29f1-4ac0-a89d-23d9c2bab6db",
    turnId: "3e43d597-1998-4365-b218-7d2bfc87011e",
    text: "Checking now.",
    sequence: 4,
    createdAt: later,
    startedAt: later
  }
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "cancelled" })
  f.detail.items.push(user, next)
  f.detail.nextAfter = "after:" + next.sequence
  setSession(f, { workingStartedAt: later })
  f.detail.eventCursor++
  f.navigation.eventCursor++
  mirrorTranscript(f.detail)
}
