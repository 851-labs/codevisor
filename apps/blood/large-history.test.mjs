import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const transcript = `GET /v1/sessions/${sessionId}/transcript`
const blockSize = 8192
const previewSize = 24_000
const original = { text: report("Head east."), title: "Read east.txt" }
const revised = { text: report("Head west."), title: "Read west.txt" }

test("older history refreshes a 25,000-character reply and its Worked link", posix, async (t) => {
  const server = await historyServer(t, { count: 16 })
  const item = server.items[5]
  publishAnswer(server, item, original)

  const client = await managedClient(server.home, "read-only")
  t.after(() => client.close())
  const tail = await client.open(sessionId)
  assert.ok(tail.history_key)
  assert.ok(tail.history_first > item.sequence)
  assert.ok(!server.requests.some((path) => path.includes("/body?")))

  const first = await readEarlier(client, server, tail, item, original.text)
  await assertWorked(client, first.detail, original.title)

  server.refresh(2)
  item.revision++
  item.textRevision = server.detail.eventCursor
  item.textGeneration++
  publishAnswer(server, item, revised)

  const fresh = await client.open(sessionId)
  assert.equal(fresh.history_key, tail.history_key)
  assert.ok(fresh.cursor > tail.cursor)

  const start = server.requests.length
  await assert.rejects(client.open(first.detail))
  assert.ok(!server.requests.includes(detailsPath(item), start))

  const current = await readEarlier(client, server, fresh, item, revised.text)
  assert.notEqual(current.detail, first.detail)
  await assertWorked(client, current.detail, revised.title)
})

async function readEarlier(client, { requests, items }, tail, item, text) {
  const start = requests.length
  const page = await client.open(`history:${sessionId}:${tail.before}`)
  assert.equal(page.ok, true)
  assert.equal(page.route, sessionId)
  assert.equal(page.history_key, tail.history_key)
  assert.equal(page.history_request, tail.before)
  assert.ok(!page.truncated)
  assert.deepEqual(
    [...page.lines, ...tail.lines].map(({ position, message }) => [position, message]),
    items.map(({ sequence, id }) => [sequence, id])
  )

  const reads = requests.slice(start).filter((path) => path.includes("/body?"))
  assert.deepEqual(
    reads.toSorted(),
    [0, 1, 2, 3].map((position) => bodyPath(item) + position)
  )

  const line = page.lines.find((row) => row.message === item.id)
  assert.equal(line.user, false)
  assert.ok(!line.streaming)
  assert.equal(line.text, text)
  assert.equal(line.detail, `work:${sessionId}:${item.id}:${item.revision}`)
  return line
}

async function assertWorked(client, key, title) {
  const activity = await client.open(key)
  assert.equal(activity.ok, true)
  assert.equal(activity.route, key)
  assert.equal(activity.steps[0].labels[0].text, title)
}

function report(ending) {
  return "Field notes\n\n".padEnd(25_000 - ending.length, "Follow the river.\n") + ending
}

function bodyPath(item) {
  const key = encodeURIComponent("message::" + item.messageId)
  return `${transcript}/${item.id}/body?key=${key}&field=text&position=`
}

function detailsPath(item) {
  return `${transcript}/${item.id}/details?after=latest`
}

function publishAnswer({ routes, detail }, item, { text, title }) {
  item.hasDetails = true
  routes[detailsPath(item)] = () => workedPage(item, detail.eventCursor, title)

  item.text = text.slice(0, previewSize)
  const pageCount = Math.ceil(text.length / blockSize)
  Object.assign(item.textResource.fields[0], {
    sizeBytes: text.length * 2,
    pageCount,
    revision: item.textRevision,
    generation: item.textGeneration
  })

  for (let position = 0; position < pageCount; position++) {
    const start = position * blockSize
    const body = {
      position,
      encoding: "text",
      revision: item.textGeneration,
      text: text.slice(start, start + blockSize)
    }
    if (position + 1 < pageCount) body.nextPosition = position + 1
    routes[bodyPath(item) + position] = () => ({ status: 200, body })
  }
}

function workedPage(item, eventCursor, title) {
  const position = item.textPosition - 1
  const revision = item.textRevision - 1
  const payload = {
    sessionUpdate: "tool_call",
    sessionId,
    chatItemId: item.id,
    toolCallId: "notes",
    isSnapshot: true,
    statePosition: position,
    stateRevision: revision,
    kind: "read",
    title,
    status: "completed"
  }
  const entries = [{ key: "tool:notes", position, revision, payload }]
  return { status: 200, body: { itemId: item.id, revision: item.revision, eventCursor, entries } }
}

for (const fault of ["position", "generation", "missing page"]) {
  test(
    "earlier messages retry at the same cursor after a body failure, " + fault,
    posix,
    async (t) => {
      const server = await historyServer(t, { count: 16 })
      const item = server.items[5]
      publishAnswer(server, item, original)
      const client = await managedClient(server.home, "read-only")
      t.after(() => client.close())
      const tail = await client.open(sessionId)
      const path = bodyPath(item) + 3
      const load = server.routes[path]
      server.routes[path] = () => {
        const { body } = load()
        if (fault === "missing page") return { status: 404, body: {} }
        if (fault === "generation") {
          item.textGeneration++
          item.textResource.fields[0].generation = item.textGeneration
          return { status: 200, body }
        }
        return { status: 200, body: { ...body, position: 2 } }
      }
      await assert.rejects(
        client.open("history:" + sessionId + ":" + tail.before),
        /Earlier answer/
      )
      assert.ok(server.requests.includes(path))
      const fresh = await client.open(sessionId)
      assert.equal(fresh.history_key, tail.history_key)
      assert.equal(fresh.before, tail.before)
      publishAnswer(server, item, original)
      await readEarlier(client, server, fresh, item, original.text)
    }
  )
}

async function repeated(t) {
  const server = await historyServer(t, { count: 14 })
  const item = server.items.at(-1)
  publishAnswer(server, item, original)
  server.refresh()
  const client = await managedClient(server.home, "read-only")
  t.after(() => client.close())
  let calls = 0
  async function open(reads) {
    const reply = await client.open(sessionId)
    assert.ok(reply.history_key)
    const requests = server.requests.slice(calls)
    calls = server.requests.length
    assert.equal(requests.filter((path) => path.includes("/body?")).length, reads)
    return reply.lines.find((line) => line.message === item.id)?.text
  }
  assert.equal(await open(4), original.text)
  return { server, item, open }
}
test(
  "refreshes reuse only visible completed text for the same item, revision and generation",
  posix,
  async (t) => {
    const { server, item, open } = await repeated(t)
    server.refresh(2)
    assert.equal(await open(0), original.text)
    item.textGeneration++
    publishAnswer(server, item, revised)
    assert.equal(await open(4), revised.text)
    item.textRevision++
    publishAnswer(server, item, original)
    assert.equal(await open(4), original.text)
    item.revision++
    assert.equal(await open(4), original.text)
    assert.equal(await open(0), original.text)
  }
)
test(
  "rechecking the preview and its public mirror takes precedence over cached text",
  posix,
  async (t) => {
    const { server, item, open } = await repeated(t)
    server.detail.conversation.at(-1).hidden = true
    assert.equal(await open(0), undefined)
    server.refresh()
    assert.equal(await open(4), original.text)
    item.private = true
    assert.equal(await open(0), undefined)
  }
)
test(
  "a harness account change discards body reuse even if the item is unchanged",
  posix,
  async (t) => {
    const { server, open } = await repeated(t)
    setSession(server, { harnessAccountId: "new-account" })
    assert.equal(await open(4), original.text)
  }
)
