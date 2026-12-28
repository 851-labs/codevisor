import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chat, later, select, sessionId } from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"

test("an older read keeps the ticket but cannot authorize a write", async () => {
  const f = offeredChat()
  const older = previous(f)
  await f.delivery.reconcile(older.expected, older.detail)
  assert.equal(f.offer(older), f.ticket)

  f.detail.eventCursor--
  assert.equal(await f.submit(), "blocked")
  assert.deepEqual(f.posts, [])
  f.detail.eventCursor++
  assert.equal(await f.submit(), "accepted")
  assert.equal(f.posts[0].messageId, f.ticket)
})

test("an older eligible read cannot undo a newer revocation", async () => {
  const f = offeredChat()
  const busy = structuredClone(f.detail)
  busy.eventCursor++
  busy.promptQueue.push({ id: "waiting" })
  assert.equal(f.delivery.offer(f.expected, f.navigation, busy), undefined)
  assert.equal(f.offer(), undefined)
  assert.equal(await f.submit(), "blocked")
  assert.deepEqual(f.posts, [])

  f.detail.eventCursor = busy.eventCursor
  const replacement = f.offer()
  assert.ok(replacement)
  assert.notEqual(replacement, f.ticket)
  f.receipt.queueItemId = replacement
  assert.equal(await f.submit({ ticket: replacement }), "accepted")
  assert.deepEqual(
    f.posts.map((post) => post.messageId),
    [replacement]
  )
})

for (const [change, alter] of [
  ["configuration", (page) => select(page, "model", "gpt-5.3-codex")],
  ["tail", (page) => Object.assign(page.detail.items.at(-1), { revision: 2 })],
  ["eligibility", (page) => Object.assign(page.detail, { hasNewer: true })],
  [
    "checkout creation",
    (page) => {
      page.expected.checkoutCreated = later
      page.navigation.checkouts[0].createdAt = later
    }
  ]
]) {
  test("an older read with changed " + change + " revokes the unused ticket", async () => {
    const f = offeredChat()
    const older = previous(f)
    alter(older)
    assert.equal(f.offer(older), undefined)
    assert.equal(f.offer(previous(f)), undefined)
    assert.equal(await f.submit(), "blocked")
    assert.deepEqual(f.posts, [])
  })
}

test("a replacement directory at the same path cannot inherit a retained ticket", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "blood-ticket-"))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(realpathSync.native(folder), "checkout")
  mkdirSync(root)
  const f = offeredChat(root)
  renameSync(root, join(folder, "original"))
  mkdirSync(root)
  assert.equal(f.offer(previous(f)), undefined)
  assert.equal(await f.submit(), "blocked")
  assert.deepEqual(f.posts, [])
})

test("a cursor regression between upload checks blocks the POST", async () => {
  const f = offeredChat()
  const send = () => f.submit({ files: fileIds })
  f.detail.eventCursor++
  const status = await duringUpload(f.files, send, () => {
    f.detail.eventCursor--
  })
  assert.equal(status, "blocked")
  assert.deepEqual(f.posts, [])
})

test("an invalid session cursor cannot authorize a check or supply a replacement ticket", async () => {
  for (const cursor of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "11"]) {
    const f = offeredChat()
    f.detail.eventCursor = cursor
    assert.equal(await f.submit(), "blocked")
    assert.equal(f.offer(), undefined)
    assert.deepEqual(f.posts, [])
  }
})

test("a stale echo cannot consume a lost receipt or change the retry body", async () => {
  const f = offeredChat()
  f.receipt.accepted = false
  assert.equal(await f.submit(), "unknown")
  const older = previous(f)
  older.detail.items.push(echo(f))
  assert.equal(await f.delivery.reconcile(f.expected, older.detail), undefined)
  assert.equal(f.offer(older), undefined)

  f.receipt.accepted = true
  f.detail.eventCursor--
  assert.equal(await f.submit({ retry: true }), "unknown")
  assert.equal(f.posts.length, 1)
  f.detail.eventCursor++
  assert.equal(await f.submit({ retry: true }), "accepted")
  assert.equal(f.posts.length, 2)
  assert.deepEqual(f.posts[1], f.posts[0])
})

test("an earlier transcript lookup cannot confirm a send after the session advanced", async () => {
  const f = offeredChat()
  f.receipt.accepted = false
  assert.equal(await f.submit(), "unknown")
  const history = Promise.withResolvers()
  const page = { ...f.detail, nextBefore: "10" }
  const pending = f.delivery.reconcile(f.expected, page, () => history.promise)
  f.detail.eventCursor++
  assert.equal(f.offer(), undefined)
  history.resolve({ eventCursor: f.detail.eventCursor, items: [echo(f)] })
  assert.equal(await pending, undefined)
  assert.equal(f.offer(), undefined)

  const fresh = { ...f.detail, nextBefore: "10" }
  assert.equal(await f.delivery.reconcile(f.expected, fresh, () => history.promise), f.ticket)
  assert.equal(await f.submit({ retry: true }), "blocked")
  assert.equal(f.posts.length, 1)
})

test("a newer history cursor prevents a ticket from older session detail", async () => {
  const f = offeredChat()
  delete f.receipt.queueItemId
  delete f.receipt.delivered
  assert.equal(await f.submit(), "unknown")

  const history = advancePastPrompt(f)
  const reconcile = () => f.delivery.reconcile(f.expected, f.detail, () => history)
  await reconcile()
  assert.equal(f.offer(), undefined)

  f.detail.eventCursor = history.eventCursor
  assert.equal(await reconcile(), f.ticket)
  const next = f.offer()
  assert.ok(next)
  assert.notEqual(next, f.ticket)
  assert.equal(f.posts.length, 1)
})

function advancePastPrompt(f) {
  const { detail } = f
  const [user, assistant] = detail.items
  const items = [
    ...detail.items,
    { ...user, ...echo(f), id: "sent" },
    { ...assistant, id: "reply", sequence: 4 }
  ]
  const last = items.at(-1).sequence
  installLatestTurns(detail, last + 1)

  return {
    items,
    eventCursor: detail.eventCursor + 1,
    hasMore: false,
    hasNewer: true,
    nextAfter: "after:" + last,
    stateUpdates: detail.stateUpdates,
    setupActivities: detail.setupActivities
  }
}

function installLatestTurns(detail, first) {
  const detailLimit = 8
  const turn = detail.items
  detail.items = Array.from({ length: detailLimit }, (_, index) => {
    const sequence = first + index
    return { ...turn[index % turn.length], id: "recent-" + sequence, sequence }
  })
  detail.conversation = detail.items.map(({ id, role, text, createdAt, isGenerating }) => {
    return { id, role, text, createdAt, isGenerating }
  })
  detail.hasMore = true
  detail.nextBefore = String(first)
  detail.nextAfter = "after:" + detail.items.at(-1).sequence
  detail.eventCursor = 40
}

function offeredChat(root = realpathSync.native(import.meta.dirname)) {
  const { expected, navigation, detail } = chat(root)
  const files = stagedFiles()
  const posts = []
  const receipt = { accepted: true, sessionId, delivered: "queued" }
  const delivery = new Delivery({
    files,
    check: () => structuredClone({ navigation, page: detail, queue: [] }),
    post(_, body) {
      posts.push(structuredClone(body))
      return receipt
    }
  })
  const offer = (page = { expected, navigation, detail }) =>
    delivery.offer(page.expected, page.navigation, page.detail)
  const ticket = offer()
  assert.ok(ticket)
  receipt.queueItemId = ticket
  const request = { session: sessionId, ticket, text: "Continue", retry: false }
  const submit = (fields) => delivery.submit({ ...request, ...fields })
  return { expected, navigation, detail, files, posts, receipt, delivery, offer, ticket, submit }
}

function previous({ expected, navigation, detail }) {
  const page = structuredClone({ expected, navigation, detail })
  page.detail.eventCursor--
  return page
}

function echo(f) {
  const { messageId, text } = f.posts[0]
  return { sessionId, messageId, role: "user", text, sequence: 3 }
}

test("a receipt for the original ticket cannot confirm a replacement", async () => {
  const f = offeredChat()
  f.detail.eventCursor++
  const ticket = f.offer()
  assert.ok(ticket && ticket !== f.ticket)
  assert.equal(await f.submit({ ticket }), "unknown")
  assert.deepEqual(
    f.posts.map((post) => post.messageId),
    [ticket]
  )
})
