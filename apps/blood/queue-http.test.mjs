import assert from "node:assert/strict"
import { test } from "node:test"

import { messageId, sessionId } from "./delivery-fixture.mjs"
import { managedConnection } from "./local-connection.mjs"
import { fetch as loopbackFetch } from "./mac/loopback.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { worktreeWriter } from "./worktree-http.mjs"

const posixOnly = { skip: process.platform === "win32" }
const session = "sessions/" + sessionId
const queue = session + "/queue"
const item = queue + "/" + messageId
const sendNow = item + "/send-now"
const otherId = "e7d930b5-ef11-4d8a-82cc-279291597006"
const revision = { text: "Check the café.\nKeep the accents." }
const order = { queueItemIds: [otherId, messageId] }
const edit = ["PATCH", item, revision]
const reorder = ["PATCH", queue, order]
const remove = ["DELETE", queue + "/" + otherId, undefined]
const send = ["POST", sendNow, {}]

test("each queue write dispatches on the same turn as its final check", posixOnly, async (t) => {
  const { write, server, dispatches } = await connect(t)
  const writesPerCheck = []
  function validate(page, ownership) {
    assert.equal(page.session.id, sessionId)
    assert.equal(page.eventCursor, server.detail.eventCursor)
    assert.deepEqual(page.promptQueue, server.detail.promptQueue)
    assert.deepEqual(ownership, { navigation: server.navigation, queue: server.queue })
    const before = dispatches.length
    queueMicrotask(() => writesPerCheck.push(dispatches.length - before))
  }

  const draft = { ...revision }
  const pending = write("PATCH", item, draft, validate)
  draft.text = "New draft while the final reads are pending"
  const changed = await pending
  assert.equal(changed.id, messageId)
  assert.equal(changed.text, revision.text)
  assert.deepEqual(changed.attachments, attachments)

  const ordered = await write(...reorder, validate)
  assert.deepEqual(
    ordered.map((row) => row.id),
    ["steer_1", otherId, messageId]
  )
  assert.deepEqual(ordered[2], changed)

  const receipt = await write(...send, validate)
  assert.deepEqual(receipt, {
    accepted: true,
    sessionId,
    queueItemId: messageId,
    delivered: "steered"
  })
  assert.equal(await write(...remove, validate), undefined)
  assert.deepEqual(
    server.queue.map((row) => row.id),
    ["steer_1"]
  )
  assert.deepEqual(writesPerCheck, [1, 1, 1, 1])
  assert.deepEqual(server.writes(), [edit, reorder, send, remove].map(route))
  assert.equal(dispatches.at(-1).body, undefined)
  assert.equal(dispatches.at(-1).headers?.["Content-Type"], undefined)
})

test("all queue actions require a validator and a live writer", posixOnly, async (t) => {
  const { write, writer, server } = await connect(t)
  for (const action of [edit, reorder, remove, send]) {
    await assert.rejects(write(...action), /Queue check required/)
    await assert.rejects(write(...action, true), /Queue check required/)
    for (const live of [false, "read-only"])
      await assert.rejects(
        writer(live)(...action, () => {}),
        /Read-only worktree/
      )
  }
  assert.deepEqual(server.requests, [])
})

test("malformed queue actions cannot fall through to a generic write", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  for (const request of [
    ["DELETE", queue],
    ["POST", queue, {}],
    ["GET", queue],
    ["POST", item, {}],
    ["PUT", item, revision],
    ["delete", item],
    ["DELETE", item, {}],
    ["DELETE", item, null],
    ["PATCH", queue, revision],
    ["PATCH", queue, { queueItemIds: [messageId, "other/item"] }],
    ["PATCH", item, order],
    ["PATCH", item, { ...revision, attachments: null }],
    ["PATCH", sendNow, revision],
    ["DELETE", sendNow],
    ["POST", sendNow, revision],
    ["POST", queue + "/send-now"],
    ["POST", item + "/send"],
    ["POST", sendNow + "/extra"],
    ["DELETE", queue + "/"],
    ["DELETE", item + "?force=1"],
    ["DELETE", item + "#other"],
    ["DELETE", queue + "/one%2Ftwo"],
    ["DELETE", queue + "//" + messageId],
    ["DELETE", "sessions//queue/" + messageId],
    ["DELETE", session + "/./queue/" + messageId],
    ["DELETE", session + "//queue/" + messageId]
  ]) {
    const [method, path, body] = request
    const checked = write(method, path, body, () => {})
    await assert.rejects(checked, /Invalid queue action/, route(request))
    await assert.rejects(write(...request), /Queue check required/, route(request))
  }
  assert.deepEqual(server.requests, [])
})

test("a changed queue or a deferred check prevents submission", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const stale = new Error("Another client edited this message")
  const changed = structuredClone(server.queue)
  changed.find((row) => row.id === messageId).text = "Updated elsewhere"
  server.pages.set("/v1/" + queue, changed)
  function validate(page, current) {
    const saved = page.promptQueue.find((row) => row.id === messageId)
    const visible = current.queue.find((row) => row.id === messageId)
    if (visible.text !== saved.text) throw stale
  }

  await assert.rejects(write(...edit, validate), stale)
  server.pages.set("/v1/" + queue, server.queue)
  await assert.rejects(
    write(...remove, () => false),
    /Queue check failed/
  )
  await assert.rejects(
    write(...send, async () => true),
    /synchronous/
  )
  await assert.rejects(
    write(...reorder, () => Promise.reject(stale)),
    /synchronous/
  )
  assert.deepEqual(server.writes(), [])
})

test("an unavailable queue blocks the final check and the write", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const path = "/v1/" + queue
  server.pages.delete(path)
  server.routes["GET " + path] = () => ({ status: 503, body: {} })
  const validate = t.mock.fn()

  await assert.rejects(write(...reorder, validate), /Worktree request failed/)
  assert.equal(validate.mock.callCount(), 0)
  assert.deepEqual(
    server.requests.filter((value) => value.endsWith(path)),
    ["GET " + path]
  )
  assert.deepEqual(server.writes(), [])
})

test(
  "only queue item deletion accepts 204 among queue operations and Send Now requires 200",
  posixOnly,
  async (t) => {
    const { write, server } = await connect(t)
    const attempts = []
    for (const [action, status] of [
      [edit, 204],
      [reorder, 204],
      [send, 201],
      [send, 202],
      [send, 204],
      [remove, 200],
      [remove, 409]
    ]) {
      server.routes[route(action)] = () => ({ status, body: {} })
      await assert.rejects(
        write(...action, () => {}),
        { status }
      )
      attempts.push(route(action))
    }
    await assert.rejects(write("DELETE", session + "/goal"), /check required/)
    const unrelated = ["DELETE", session + "/unrelated"]
    server.routes[route(unrelated)] = () => ({ status: 204 })
    await assert.rejects(write(...unrelated), { status: 204 })
    assert.deepEqual(server.writes(), [...attempts, route(unrelated)])
  }
)

test("a 204 from a replaced machine cannot confirm a deletion", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const destroy = server.routes[route(remove)]
  server.routes[route(remove)] = (body, context) => {
    context.info.machineId = "replacement"
    return destroy(body, context)
  }
  await assert.rejects(
    write(...remove, () => {}),
    /Local machine changed/
  )
  assert.deepEqual(server.writes(), [route(remove)])
})

test("a lost Send Now response never repeats the mutation", posixOnly, async (t) => {
  const { write, server } = await connect(t)
  const deliver = server.routes[route(send)]
  server.routes[route(send)] = (body, context) => {
    deliver(body, context)
    return { disconnect: true }
  }
  await assert.rejects(write("POST", sendNow, undefined, () => {}))
  assert.equal(
    server.queue.some((row) => row.id === messageId),
    false
  )
  assert.deepEqual(server.writes(), [route(send)])
})

function route([method, path]) {
  return method + " /v1/" + path
}

async function connect(t) {
  const items = [
    { id: "steer_1", text: "Review first", steered: true },
    { id: messageId, text: "Review next", attachments },
    { id: otherId, text: "Summarize" }
  ]
  const server = await queuedServer(t, { items })
  const dispatches = []
  t.mock.method(globalThis, "fetch", (url, request) => {
    if (request.method) dispatches.push(request)
    return loopbackFetch(url, request)
  })
  const { record, checkMachine } = await managedConnection(server.home, "interactive")
  server.requests.length = 0
  const stop = new AbortController()
  t.after(() => stop.abort())
  const writer = (live) => worktreeWriter(record, live, stop, checkMachine)
  return { write: writer(true), writer, server, dispatches }
}
