import assert from "node:assert/strict"
import { test } from "node:test"

import { later, messageId, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { queueLimit } from "./prompt-queue.mjs"
import { page as questionPage } from "./question-fixture.mjs"
import { sideId } from "./question-server.mjs"
import { discoverSteering, queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue"
const checks = ["/v1/navigation", sessionPath, queuePath]
const waiting = { text: "Check the parser.", steered: true }
const ids = (rows) => rows.map((row) => row.id)

async function connect(t, items) {
  const server = await queuedServer(t, { items })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

async function queueRequest({ client, queue }, fields) {
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.match(page.queue_action, /\S/)
  assert.deepEqual(ids(page.prompts), ids(queue))
  return { session: sessionId, ticket: page.queue_action, ...fields }
}

async function submit(client, request) {
  const reply = await client.queue(request)
  assert.equal(reply.route, "@queue")
  return reply.ok
}

function assertPreflight(requests) {
  for (const path of checks) {
    assert.equal(requests.filter((request) => request === "GET " + path).length, 2, path)
  }
}

test("concurrent deletes with one ticket remove only the chosen ID", posixOnly, async (t) => {
  const server = await connect(t, ["Review both.", "Review both."])
  const { client, queue, requests, writes } = server
  const [keep, item] = ids(queue)
  const request = await queueRequest(server, { action: "delete", item })
  const start = requests.length
  const results = await Promise.all([submit(client, request), submit(client, { ...request })])
  assert.deepEqual(results.toSorted(), [false, true])
  const route = "DELETE " + queuePath + "/" + item
  assertPreflight(requests.slice(start, requests.indexOf(route)))
  assert.equal(await submit(client, { ...request, item: keep }), false)
  assert.deepEqual(writes(), [route])
  assert.deepEqual(ids(queue), [keep])
})

test("reorder PATCH contains exactly the pending IDs in the chosen order", posixOnly, async (t) => {
  const server = await connect(t, [waiting, "First", "Second", "Third"])
  const [steered, first, second, third] = ids(server.queue)
  const order = [third, first, second]
  const route = "PATCH " + queuePath
  const patch = t.mock.method(server.routes, route)
  const request = await queueRequest(server, { action: "order", order: [...order] })
  assert.equal(await submit(server.client, request), true)
  assert.deepEqual(server.writes(), [route])
  assert.deepEqual(patch.mock.calls[0].arguments[0].queueItemIds, order)
  assert.deepEqual(ids(server.queue), [steered, ...order])
})

test("editing replaces the full text and preserves both attachment refs", posixOnly, async (t) => {
  const server = await connect(t, [{ text: "Review these.", attachments }])
  const [item] = ids(server.queue)
  const text = "  Check the café name.\nKeep the accents.  "
  const request = await queueRequest(server, { action: "edit", item, text })
  const reply = await server.client.queue(request)
  assert.equal(reply.ok, true)
  assert.match(reply.queue_version, /\S/)
  const refreshed = await server.client.open(sessionId)
  assert.equal(refreshed.queue_edits[0].version, reply.queue_version)
  assert.deepEqual(server.writes(), ["PATCH " + queuePath + "/" + item])
  assert.equal(server.queue[0].text, text)
  assert.deepEqual(server.queue[0].attachments, attachments)
})

for (const kind of ["waiting", "pending"]) {
  const items = kind === "waiting" ? [waiting] : [waiting, "Review the tests."]
  test("Send Now posts only the selected " + kind + " prompt", posixOnly, async (t) => {
    const server = await connect(t, items)
    const remaining = ids(server.queue)
    const item = remaining.pop()
    if (kind === "pending") await discoverSteering(server, server.client)
    const request = await queueRequest(server, { action: "now", item })
    assert.equal(await submit(server.client, request), true)
    assert.deepEqual(server.writes(), ["POST " + queuePath + "/" + item + "/send-now"])
    assert.deepEqual(ids(server.queue), remaining)
  })
}

test("missing, foreign or conflicting fields block queue writes", posixOnly, async (t) => {
  const server = await connect(t, [waiting, "First", "Second"])
  const [steered, item, other] = ids(server.queue)
  const remove = { action: "delete", item }
  for (const key of ["session", "ticket", "action", "item"]) {
    const request = await queueRequest(server, remove)
    delete request[key]
    assert.equal(await submit(server.client, request), false, key)
  }
  for (const fields of [
    { ...remove, ticket: messageId },
    { ...remove, session: sideId },
    { ...remove, item: messageId },
    { ...remove, text: "Unexpected" },
    { action: "now", item: messageId },
    { action: "now", item, order: [other, item] },
    { action: "edit", item },
    { action: "edit", item, text: 42 },
    { action: "edit", item: messageId, text: "Replace" },
    { action: "edit", item, text: "Replace", attachments },
    { action: "order" },
    { action: "order", order: [other, item], item },
    { action: "order", order: [other] },
    { action: "order", order: [other, other] },
    { action: "order", order: [other, messageId] },
    { action: "order", order: [steered, other, item] }
  ]) {
    const request = await queueRequest(server, fields)
    assert.equal(await submit(server.client, request), false, JSON.stringify(fields))
  }
  assert.deepEqual(server.writes(), [])
})

test("read-only cannot use an interactive ticket on the same queue", posixOnly, async (t) => {
  const server = await connect(t, ["Review this."])
  const reader = await managedClient(server.home, "read-only")
  t.after(() => reader.close())
  const page = await reader.open(sessionId)
  assert.deepEqual(ids(page.prompts), ids(server.queue))
  assert.ok(!page.queue_action)
  const request = await queueRequest(server, { action: "delete", item: server.queue[0].id })
  if (reader.queue) assert.equal(await submit(reader, request), false)
  assert.deepEqual(server.writes(), [])
})

function finishTurn(server) {
  setSession(server, { sidebarState: "idle", workingStartedAt: undefined })
  const answer = server.detail.items.at(-1)
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
  mirrorTranscript(server.detail)
}

for (const [reason, items, change] of [
  ["an empty queue", []],
  ["an idle chat", ["Visible"], finishTurn],
  ["a hidden row", ["Visible", { text: "Hidden", visibility: "hidden" }]],
  ["an undisplayed tail", Array(queueLimit + 1).fill("Review this.")],
  ["a stale transcript", ["Visible"], ({ detail }) => (detail.hasNewer = true)],
  ["disagreeing snapshots", ["Visible"], ({ detail }) => (detail.promptQueue[0].text = "Older")]
]) {
  test("no action ticket for " + reason, posixOnly, async (t) => {
    const server = await connect(t, items)
    change?.(server)
    const page = await server.client.open(sessionId)
    assert.equal(page.ok, true)
    assert.ok(!page.queue_action)
    assert.deepEqual(server.writes(), [])
  })
}

test("a question blocks Send Now and withholds further actions", posixOnly, async (t) => {
  const server = await connect(t, ["Review this."])
  await discoverSteering(server, server.client)
  const request = await queueRequest(server, { action: "now", item: server.queue[0].id })
  setSession(server, {
    sidebarState: "waitingForUser",
    workingStartedAt: undefined,
    actionRequired: true,
    actionRequiredKind: "question"
  })
  const { items, pendingQuestion } = questionPage()
  const { id, turnId } = server.detail.items.pop()
  server.detail.items.push({ ...items[0], id, turnId })
  server.detail.pendingQuestion = pendingQuestion
  mirrorTranscript(server.detail)
  server.detail.eventCursor++
  server.navigation.eventCursor++
  assert.equal(await submit(server.client, request), false)
  const page = await server.client.open(sessionId)
  assert.ok(page.question)
  assert.ok(!page.queue_action)
  assert.deepEqual(server.writes(), [])
})

function atFinalCheck({ pages }) {
  for (const path of checks) {
    const latest = pages.get(path)
    const before = structuredClone(latest)
    pages.set(path, {
      toJSON() {
        pages.set(path, latest)
        return before
      }
    })
  }
}

for (const [field, change] of [
  ["attachment on another item", ({ queue }) => (queue[1].attachments[0].fileId = fileIds[0])],
  ["agent session", (server) => setSession(server, { agentSessionId: "replacement-thread" })]
]) {
  test("a changed " + field + " at final preflight stops deletion", posixOnly, async (t) => {
    const server = await connect(t, ["First", { text: "Second", attachments }])
    const request = await queueRequest(server, { action: "delete", item: server.queue[0].id })
    const start = server.requests.length
    atFinalCheck(server)
    change(server)
    server.detail.promptQueue = structuredClone(server.queue)
    assert.equal(await submit(server.client, request), false)
    assertPreflight(server.requests.slice(start))
    assert.deepEqual(server.writes(), [])
  })
}

test("only explicit discovery enables Send Now for a pending message", posixOnly, async (t) => {
  const server = await connect(t, ["One"])
  const item = server.queue[0].id
  const page = await server.client.open(sessionId)
  assert.equal(page.queue_steering, false)
  const action = { session: sessionId, ticket: page.queue_action, item, action: "now" }
  assert.equal(await submit(server.client, action), false)
  await discoverSteering(server, server.client)
  assert.equal(await submit(server.client, action), false)
  const enabled = await server.client.open(sessionId)
  assert.equal(enabled.queue_steering, true)
  assert.notEqual(page.queue_action, enabled.queue_action)
  assert.deepEqual(server.writes(), [])
})

test(
  "edit identities track complete queue rows through unrelated changes and actions",
  posixOnly,
  async (t) => {
    const text = "a".repeat(600)
    const { client, queue, detail } = await connect(t, [text, text, "Other"])
    const first = await client.open(sessionId)
    const [one, two, three] = first.queue_edits
    assert.match(one.version, /\S/)
    assert.notEqual(one.version, two.version)
    assert.equal(
      await submit(client, {
        session: sessionId,
        ticket: first.queue_action,
        action: "delete",
        item: three.id
      }),
      true
    )
    const next = await client.open(sessionId)
    assert.deepEqual(next.queue_edits, [one, two])
    assert.notEqual(first.queue_action, next.queue_action)
    queue[1].text += "!"
    detail.promptQueue = structuredClone(queue)
    const current = await client.open(sessionId)
    assert.deepEqual(next.prompts, current.prompts)
    assert.deepEqual(current.queue_edits[0], one)
    assert.notEqual(current.queue_edits[1].version, two.version)
    assert.equal(current.queue_edits[1].id, two.id)
    queue[1].text = text
    queue.splice(0, queue.length, ...queue.toReversed())
    detail.promptQueue = structuredClone(queue)
    const back = await client.open(sessionId)
    assert.notEqual(back.queue_edits[0].version, two.version)
    assert.deepEqual(back.queue_edits[1], one)
  }
)

test("editing asks explicitly for complete text and revalidates on save", posixOnly, async (t) => {
  const full = "🌳".repeat(300) + " the last line\nnew line"
  const server = await connect(t, [full, { text: "Photo caption", attachments }])
  const { queue, client } = server
  const page = await client.open(sessionId)
  const item = queue[0].id
  assert.notEqual(page.prompts[0].text, full)
  assert.deepEqual(ids(page.queue_edits), ids(queue))
  assert.deepEqual(
    page.queue_edits.map((row) => row.complete),
    [false, true]
  )
  assert.ok(!JSON.stringify(page).includes("the last line"))
  const target = { ticket: page.queue_action, session: sessionId, item }
  const opened = await client.queue({ ...target, action: "open" })
  assert.deepEqual(opened, {
    route: "@queue",
    ok: true,
    ticket: page.queue_action,
    queue_text: full
  })
  server.detail.items.at(-1).revision++
  server.detail.eventCursor++
  assert.equal((await client.open(sessionId)).queue_action, target.ticket)
  server.queue[1].text = "Changed in Swift"
  server.detail.promptQueue = structuredClone(queue)
  const save = { ...target, action: "edit", text: full + " corrected" }
  assert.equal(await submit(client, save), false)
  assert.equal(server.queue[0].text, full)
  assert.deepEqual(server.writes(), [])
})

test("link targets and macros are never surfaced through Edit", posixOnly, async (t) => {
  const server = await connect(t, [
    "[read](https://private.invalid/abc)",
    "/example help",
    "Visible"
  ])
  const { queue, client } = server
  const page = await client.open(sessionId)
  assert.deepEqual(ids(page.queue_edits), [queue[2].id])
  assert.ok(!JSON.stringify(page).includes("private.invalid"))
  for (const { id: item } of queue.slice(0, 2)) {
    const request = { session: sessionId, item, ticket: page.queue_action }
    assert.equal(await submit(client, { ...request, action: "open" }), false)
    assert.equal(await submit(client, { ...request, action: "edit", text: "unsafe" }), false)
  }
  assert.deepEqual(server.writes(), [])
})

test("an uncertain queue response cannot repeat without a fresh ticket", posixOnly, async (t) => {
  const server = await connect(t, ["First", "Other"])
  const item = server.queue[0].id
  const path = "DELETE " + queuePath + "/" + item
  const request = await queueRequest(server, { action: "delete", item })
  const remove = server.routes[path]
  server.routes[path] = (body) => {
    remove(body)
    return { disconnect: true }
  }
  assert.deepEqual(await server.client.queue(request), {
    route: "@queue",
    ok: false,
    reason: "unconfirmed"
  })
  assert.equal(await submit(server.client, request), false)
  const fresh = await server.client.open(sessionId)
  assert.notEqual(fresh.queue_action, request.ticket)
  assert.equal(fresh.prompts.length, 1)
  assert.deepEqual(server.writes(), [path])
})

test("reordering captures the entire request before verification", posixOnly, async (t) => {
  const server = await connect(t, ["One", "Two"])
  const [first, second] = server.queue
  const order = [second.id, first.id]
  const request = await queueRequest(server, { action: "order", order })
  const pending = server.client.queue(request)
  order.splice(0, 2, first.id, second.id)
  assert.equal((await pending).ok, true)
  assert.deepEqual(ids(server.queue), [second.id, first.id])
})
