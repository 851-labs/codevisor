import assert from "node:assert/strict"
import { test } from "node:test"

import { mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sessionPath = "/v1/sessions/" + sessionId
const promptRoute = "POST " + sessionPath + "/prompt"
const text = "Include the test results in your summary."

test("three identical follow-ups each get a fresh queue ticket", posixOnly, async (t) => {
  const server = await connect(t)
  const { client } = server
  const promptCount = 3
  const pending = []
  let request = await followup(client, pending)

  while (pending.length < promptCount) {
    assert.equal(await client.submit(request), "queued")
    pending.push({ id: request.ticket, text, files: 0, steered: false })
    const next = await followup(client, pending)

    assert.equal(await client.submit(request), "blocked")
    assert.equal(await client.submit({ ...request, retry: true }), "blocked")
    request = next
  }
  assertPosts(server, pending)
})

test("an existing queue still accepts a follow-up as the answer grows", posixOnly, async (t) => {
  const server = await withPendingPrompts(t)
  const { client, request } = server
  const unread = changeDuringPreflight(server, "final", growAnswer)

  assert.equal(await client.submit(request), "queued")
  assert.deepEqual([...unread], [])
  assert.equal(await client.submit({ ...request, text: "A different draft." }), "blocked")
  assert.equal(await client.submit({ ...request, retry: true }), "queued")
  assertPosts(server, [{ id: request.ticket, text }])
})

for (const [field, change] of [
  ["queue order", ({ queue }) => queue.push(queue.shift())],
  ["queued attachment ID", replaceAttachment],
  ["agent session", (server) => setSession(server, { agentSessionId: "replacement-thread" })]
]) {
  for (const check of ["initial", "final"]) {
    const title = `a changed ${String(field)} at the ${check} check blocks a third prompt without writes`
    test(title, posixOnly, async (t) => {
      const server = await withPendingPrompts(t)
      const unread = changeDuringPreflight(server, check, change)
      const expected = structuredClone(server.queue)

      const result = await server.client.submit(server.request)
      assert.deepEqual([...unread], [])
      assert.equal(result, "blocked")
      assert.deepEqual(server.writes(), [])
      assert.deepEqual(server.prompts, [])
      assert.deepEqual(server.queue, expected)
      assert.deepEqual(server.detail.promptQueue, expected)
    })
  }
}

async function connect(t, items = []) {
  const server = await queuedServer(t, { items })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

async function withPendingPrompts(t) {
  const item = { text: "Check the diagram.", attachments: [attachments[0]] }
  const server = await connect(t, [item, item])
  const pending = server.queue.map(({ id }) => ({ id, text: item.text, files: 1, steered: false }))
  const request = await followup(server.client, pending)
  return { ...server, request }
}

async function followup(client, pending) {
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.equal(page.route, sessionId)
  assert.equal(page.following, true)
  assert.equal(page.lines.at(-1).streaming, true)
  assert.equal(page.ticket, undefined)
  assert.deepEqual(page.prompts ?? [], pending)
  assert.match(page.queue_ticket, /^\S+$/, `expected a ticket with ${pending.length} pending`)
  assert.ok(!pending.some(({ id }) => id === page.queue_ticket))
  return { session: sessionId, ticket: page.queue_ticket, text, retry: false, delivery: "queue" }
}

function assertPosts({ prompts, writes }, sent) {
  assert.deepEqual(
    writes(),
    sent.map(() => promptRoute)
  )
  assert.equal(prompts.length, sent.length)
  const ids = new Set(sent.map(({ id }) => id))
  for (const [index, { id: messageId, text: body }] of sent.entries()) {
    const { clientActionId } = prompts[index]
    assert.match(clientActionId, /^\S+$/)
    assert.ok(!ids.has(clientActionId))
    ids.add(clientActionId)
    assert.deepEqual(prompts[index], { text: body, delivery: "queue", messageId, clientActionId })
  }
}

function changeDuringPreflight(server, check, change) {
  const { pages, queue, detail, navigation } = server
  const paths = ["/v1/navigation", sessionPath, sessionPath + "/queue"]
  const before = structuredClone(paths.map((path) => pages.get(path)))
  change(server)
  detail.promptQueue = structuredClone(queue)
  detail.eventCursor++
  navigation.eventCursor++

  const unread = new Set(paths)
  for (const [index, path] of paths.entries()) {
    const latest = pages.get(path)
    const snapshots = check === "final" ? [before[index], latest] : [latest]
    serveSnapshots(pages, path, snapshots, unread)
  }
  return unread
}

function serveSnapshots(pages, path, snapshots, unread) {
  pages.set(path, {
    toJSON() {
      if (snapshots.length > 1) return snapshots.shift()
      const [latest] = snapshots
      unread.delete(path)
      pages.set(path, latest)
      return latest
    }
  })
}

function replaceAttachment({ queue }) {
  queue[1].attachments[0].fileId = fileIds[0]
}

function growAnswer({ detail }) {
  const answer = detail.items.at(-1)
  answer.text = "I found two changes."
  answer.revision++
  mirrorTranscript(detail)
}

test(
  "a visible queue rotates an unused ticket on reorder even at the same cursor",
  posixOnly,
  async (t) => {
    const server = await withPendingPrompts(t)
    const { client, queue, detail, request } = server
    queue.push(queue.shift())
    detail.promptQueue = structuredClone(queue)
    const fresh = await client.open(sessionId)
    assert.ok(fresh.queue_ticket)
    assert.notEqual(fresh.queue_ticket, request.ticket)
    assert.equal((await client.open(sessionId)).queue_ticket, fresh.queue_ticket)
    assert.equal(await client.submit(request), "blocked")
    assert.deepEqual(server.writes(), [])
  }
)

test(
  "a partially visible queue cannot grant a follow-up on its missing tail",
  posixOnly,
  async (t) => {
    const server = await connect(t, Array(70).fill(text))
    const page = await server.client.open(sessionId)
    assert.ok(page.queue_more > 0)
    assert.equal(page.queue_ticket, undefined)
    assert.deepEqual(server.writes(), [])
  }
)

test(
  "hidden queue data cannot recover a lost receipt or move the pending draft",
  posixOnly,
  async (t) => {
    const { client, routes, queue, detail, writes } = await connect(t)
    const accept = routes[promptRoute]
    routes[promptRoute] = (body, ctx) => {
      accept(body, ctx)
      queue[0].visibility = "hidden"
      detail.promptQueue = structuredClone(queue)
      return { disconnect: true }
    }
    const request = await followup(client, [])
    assert.equal(await client.submit(request), "unknown")
    const page = await client.open(sessionId)
    assert.ok(!page.prompts)
    assert.ok(!page.receipts)
    assert.equal(await client.submit({ ...request, retry: true }), "unknown")
    assert.ok(!page.queue_ticket)
    assert.deepEqual(writes(), [promptRoute])
  }
)

test(
  "identical outstanding prompts settle independently across a partial drain and an external edit",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { client, detail, queue, navigation } = server
    const first = await followup(client, [])
    assert.equal(await client.submit(first), "queued")
    const second = await followup(client, [{ id: first.ticket, text, files: 0, steered: false }])
    assert.equal(await client.submit(second), "queued")
    let page = await client.open(sessionId)
    assert.deepEqual(page.receipts, [
      { ticket: first.ticket, result: "queued" },
      { ticket: second.ticket, result: "queued" }
    ])
    const [user, answer] = detail.items
    Object.assign(answer, {
      isGenerating: false,
      stopReason: "end_turn",
      endedAt: answer.createdAt
    })
    function transfer(ticket, edited) {
      const next = queue.shift()
      assert.equal(next.id, ticket)
      detail.promptQueue = structuredClone(queue)
      detail.items.push({
        ...user,
        id: "user-" + ticket,
        sequence: detail.items.at(-1).sequence + 1,
        text: edited,
        messageId: ticket
      })
      detail.nextAfter = "after:" + detail.items.at(-1).sequence
      mirrorTranscript(detail)
      detail.eventCursor++
      navigation.eventCursor++
    }
    transfer(first.ticket, text)
    page = await client.open(sessionId)
    assert.deepEqual(page.receipts, [
      { ticket: first.ticket, result: "confirmed" },
      { ticket: second.ticket, result: "queued" }
    ])
    const stale = structuredClone(detail)
    transfer(second.ticket, "Edited from the other window")
    page = await client.open(sessionId)
    assert.deepEqual(page.receipts, [
      { ticket: first.ticket, result: "confirmed" },
      { ticket: second.ticket, result: "edited" }
    ])
    server.pages.set(sessionPath, stale)
    const old = await client.open(sessionId)
    assert.ok(!old.receipts)
    assert.ok(!old.queue_ticket)
    assert.ok(!old.prompts)
  }
)
