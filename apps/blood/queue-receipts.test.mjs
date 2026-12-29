import assert from "node:assert/strict"
import { test } from "node:test"

import { later, messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { sideId } from "./question-server.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sessionPath = "/v1/sessions/" + sessionId
const queuePath = sessionPath + "/queue"
const reorder = "PATCH " + queuePath

for (const [target, mismatch] of Object.entries({
  "another item": { queueItemId: messageId },
  "another session": { sessionId: sideId }
})) {
  test("Send Now cannot confirm a receipt for " + target, posixOnly, async (t) => {
    const waiting = { text: "Check the parser.", steered: true }
    const server = await connect(t, [waiting, { id: messageId, text: "Review the tests." }])
    const item = server.queue[0].id
    const route = "POST " + queuePath + "/" + item + "/send-now"
    alterReceipt(server, route, (receipt) => ({ ...receipt, ...mismatch }))

    await expectFailure(server, { action: "now", item }, route, "unconfirmed")
  })
}

for (const [field, mismatch] of Object.entries({
  "row ID": { id: messageId },
  text: { text: "Different revision." },
  "attachment ID": { attachments: [{ ...attachments[0], fileId: fileIds[0] }, attachments[1]] }
})) {
  test("an edit cannot confirm a mismatched " + field, posixOnly, async (t) => {
    const server = await connect(t, [{ text: "Review both.", attachments }])
    const item = server.queue[0].id
    const route = "PATCH " + queuePath + "/" + item
    alterReceipt(server, route, (row) => ({ ...row, ...mismatch }))

    const edit = { action: "edit", item, text: "Review only the diagram." }
    await expectFailure(server, edit, route, "unconfirmed")
  })
}

for (const [mismatch, change] of [
  ["the old order", (rows) => rows.toReversed()],
  ["a changed row", ([first, second]) => [first, { ...second, text: "Revised." }]]
]) {
  test("a reorder cannot confirm a receipt with " + mismatch, posixOnly, async (t) => {
    const server = await connect(t, ["First", "Second"])
    const [first, second] = server.queue
    const order = [second.id, first.id]
    alterReceipt(server, reorder, change)

    const fresh = await expectFailure(server, { action: "order", order }, reorder, "unconfirmed")
    assert.deepEqual(
      fresh.prompts.map((row) => row.id),
      order
    )
  })
}

test("a 409 reports busy and requires a fresh reorder ticket", posixOnly, async (t) => {
  const server = await connect(t, ["First", "Second"])
  const [first, second] = server.queue
  const action = { action: "order", order: [second.id, first.id] }
  const patch = server.routes[reorder]
  server.routes[reorder] = () => ({ status: 409, body: {} })

  const fresh = await expectFailure(server, action, reorder, "busy")
  server.routes[reorder] = patch
  const ticket = fresh.queue_action
  const reply = await server.client.queue({ session: sessionId, ticket, ...action })
  assert.deepEqual(reply, { route: "@queue", ok: true, ticket })
  assert.deepEqual(server.writes(), [reorder, reorder])
})

test("a local edit is confirmed when the revised message reaches history", posixOnly, async (t) => {
  const server = await connect(t, [])
  const { client } = server
  const { queue_ticket: item } = await client.open(sessionId)
  const draft = { session: sessionId, ticket: item, text: "Review both.", delivery: "queue" }
  assert.equal(await client.submit({ ...draft, retry: false }), "queued")

  const before = await openQueue(client)
  assert.match(before.queue_ticket, /^\S+$/)
  const ticket = before.queue_action
  const text = "Review only the parser."
  const reply = await client.queue({ session: sessionId, ticket, action: "edit", item, text })
  const fresh = await openQueue(client)
  assert.notEqual(fresh.queue_edits[0].version, before.queue_edits[0].version)
  assert.deepEqual(reply, {
    route: "@queue",
    ok: true,
    ticket,
    queue_version: fresh.queue_edits[0].version,
    queue_owned: true
  })
  assert.notEqual(fresh.queue_action, ticket)
  assert.match(fresh.queue_ticket, /^\S+$/)
  assert.notEqual(fresh.queue_ticket, before.queue_ticket)
  assert.equal(fresh.prompts[0].text, text)
  assert.deepEqual(fresh.receipts, [{ ticket: item, result: "queued" }])

  drainQueue(server)
  const history = await client.open(sessionId)
  assert.equal(history.confirmed, item)
  assert.equal(history.edited, undefined)
  assert.deepEqual(history.receipts, [{ ticket: item, result: "confirmed" }])
  assert.deepEqual(server.writes(), [
    "POST " + sessionPath + "/prompt",
    "PATCH " + queuePath + "/" + item
  ])
})

for (const action of ["edit", "delete"]) {
  test(
    action + " never confirms a prompt that started processing during the write",
    posixOnly,
    async (t) => {
      const server = await connect(t, ["Send the original text"])
      const { client, queue, routes, writes } = server
      const { queue_action: ticket } = await openQueue(client)
      const original = structuredClone(queue[0])
      const item = original.id
      const path = (action === "edit" ? "PATCH " : "DELETE ") + queuePath + "/" + item
      const apply = routes[path]
      routes[path] = (body, context) => {
        const receipt = apply(body, context)
        queue.splice(0, queue.length, original)
        drainQueue(server)
        return receipt
      }
      const change = action === "edit" ? { text: "Changed" } : {}
      const request = { session: sessionId, ticket, item, action, ...change }
      assert.deepEqual(await client.queue(request), {
        route: "@queue",
        ok: false,
        reason: "unconfirmed"
      })
      assert.equal((await client.queue(request)).ok, false)
      assert.deepEqual(writes(), [path])
    }
  )
}

async function connect(t, items) {
  const server = await queuedServer(t, { items })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

async function openQueue(client) {
  const page = await client.open(sessionId)
  assert.match(page.queue_action, /^\S+$/)
  return page
}

function alterReceipt({ routes }, route, change) {
  const write = routes[route]
  routes[route] = (body, context) => {
    const reply = write(body, context)
    return { ...reply, body: change(reply.body) }
  }
}

async function expectFailure({ client, writes }, action, route, reason) {
  const { queue_action: ticket } = await openQueue(client)
  const request = { session: sessionId, ticket, ...action }
  assert.deepEqual(await client.queue(request), { route: "@queue", ok: false, reason })
  assert.deepEqual(await client.queue(request), { route: "@queue", ok: false, reason: "changed" })

  const fresh = await openQueue(client)
  assert.notEqual(fresh.queue_action, ticket)
  assert.deepEqual(writes(), [route])
  return fresh
}

function drainQueue({ queue, detail, navigation }) {
  const { id, text } = queue.shift()
  const [user, answer] = detail.items
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
  const sequence = answer.sequence + 1
  detail.items.push({ ...user, id: "next-user", messageId: id, text, sequence, createdAt: later })
  detail.promptQueue = []
  detail.nextAfter = "after:" + sequence
  mirrorTranscript(detail)
  detail.eventCursor++
  navigation.eventCursor++
}
