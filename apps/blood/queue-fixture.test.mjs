import assert from "node:assert/strict"
import { test } from "node:test"

import { messageId, sessionId } from "./delivery-fixture.mjs"
import { accepted } from "./delivery-rules.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { runningTurn } from "./running-turn.mjs"
import { read } from "./worktree-http.mjs"
import { managedClient, projectNavigation } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const session = "sessions/" + sessionId
const queue = session + "/queue"
const promptRoute = "POST /v1/" + session + "/prompt"

test("an edited queue item cannot confirm a lost receipt by ID alone", posixOnly, async (t) => {
  const { client, routes, snapshot, write, writes } = await connect(t)
  const enqueue = routes[promptRoute]
  routes[promptRoute] = (body, context) => {
    enqueue(body, context)
    return { disconnect: true }
  }

  const page = await client.open(sessionId)
  assert.equal(page.lines.at(-1).streaming, true)
  const ticket = page.queue_ticket
  assert.match(ticket, /^\S+$/)
  const text = "Include the results."
  const request = { session: sessionId, ticket, text, delivery: "queue", retry: false }
  assert.equal(await client.submit(request), "unknown")
  const posted = await snapshot()
  assert.deepEqual(
    posted.items.map((row) => [row.id, row.text]),
    [[ticket, text]]
  )

  const retry = { ...request, retry: true }
  const path = "/" + ticket
  await write("PATCH", path, { text: "Include only the failures." })
  assert.equal(await client.submit(retry), "unknown")

  await write("PATCH", path, { text })
  assert.equal(await client.submit(retry), "queued")
  const patch = "PATCH /v1/" + queue + path
  assert.deepEqual(writes(), [promptRoute, patch, patch])
})

test("edits and send-now target the chosen ID after reordering", posixOnly, async (t) => {
  const text = "Review both changes."
  const items = [{ id: messageId, text, attachments }, text]
  const { client, snapshot, write } = await connect(t, { items })
  const initial = await snapshot()
  const [first, second] = initial.items
  assert.equal(first.id, messageId)
  assert.notEqual(second.id, first.id)

  const queueItemIds = [second.id, first.id]
  const reordered = await write("PATCH", "", { queueItemIds })
  assert.deepEqual(
    reordered.map((row) => row.id),
    queueItemIds
  )

  const revised = "Check the café name.\nKeep the accents."
  const edited = await write("PATCH", "/" + first.id, { text: revised })
  assert.equal(edited.id, first.id)
  assert.equal(edited.text, revised)
  assert.deepEqual(edited.attachments, attachments)
  const changed = await snapshot()
  assert.deepEqual(changed.items, [second, edited])
  assert.equal(changed.turn, initial.turn)
  assert.ok(changed.cursor > initial.cursor)

  const sent = await write("POST", "/" + first.id + "/send-now")
  assert.equal(accepted(sent, sessionId, first.id), true)
  assert.equal(sent.delivered, "steered")
  const remaining = await snapshot()
  assert.deepEqual(remaining.items, [second])
  assert.ok(remaining.cursor > changed.cursor)
  const pending = (await client.open(sessionId)).queue_ticket
  assert.match(pending, /^\S+$/)

  await write("DELETE", "/" + second.id)
  const empty = await snapshot()
  assert.deepEqual(empty.items, [])
  assert.ok(empty.cursor > remaining.cursor)
  assert.equal(empty.turn, initial.turn)
  const next = (await client.open(sessionId)).queue_ticket
  assert.match(next, /^\S+$/)
  assert.notEqual(next, pending)
})

async function connect(t, options) {
  const server = await queuedServer(t, options)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const { port } = server.record
  const get = (route) => read(port, route, undefined, t.signal)

  async function snapshot() {
    const info = await get("info")
    const navigation = await get("navigation")
    const route = projectNavigation(info, navigation).routes.get(sessionId)
    const detail = await get(session)
    const items = await get(queue)
    assert.deepEqual(detail.promptQueue, items)
    const turn = runningTurn(route, navigation, detail)
    assert.ok(turn)
    return { items, turn, cursor: detail.eventCursor }
  }

  return { ...server, client, snapshot }
}
