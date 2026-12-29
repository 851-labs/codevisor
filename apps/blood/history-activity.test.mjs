import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { historyServer } from "./history-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const transcript = "GET /v1/sessions/" + sessionId + "/transcript"
const turnKey = (item, revision) => "work:" + sessionId + ":" + item.id + ":" + revision

test("a prepended turn and its grouped tool output survive a tail refresh", posix, async (t) => {
  const server = await connect(t)
  const { turn, result } = await openActivity(server)
  const { client, tail, requests, recheck } = server
  assert.ok(requests.includes(recheck))

  server.refresh(2)
  const fresh = await client.open(sessionId)
  assert.equal(fresh.history_key, tail.history_key)
  assert.ok(fresh.cursor > tail.cursor)

  const start = requests.length
  await assertOutput(client, result)
  assert.equal(await resultLink(client, turn), result)
  assert.ok(requests.includes(recheck, start))
})

test("only the turn and revision offered by paging can open activity", posix, async (t) => {
  const server = await connect(t)
  await rejectBeforeDetails(server, server.key)

  const { turn, result } = await openActivity(server)
  const wrong = turnKey(server.item, server.item.revision + 1)
  await rejectBeforeDetails(server, wrong, result.replace(turn, wrong))
})

test("a visible row alone cannot authorize an unoffered detail key", posix, async (t) => {
  const server = await connect(t)
  server.item.hasDetails = false
  const line = await prepend(server)
  assert.equal(line.detail, undefined)

  server.item.hasDetails = true
  await rejectBeforeDetails(server, server.key)
})

for (const [change, update] of [
  ["a revised turn", ({ item }) => item.revision++],
  ["a replaced row", ({ item }) => (item.createdAt = item.updatedAt)],
  ["a different agent session", (server) => setSession(server, { agentSessionId: "other-thread" })],
  ["a hidden message", ({ item }) => (item.origin = "event")]
]) {
  test("older activity and output are unavailable after " + change, posix, async (t) => {
    const server = await connect(t)
    const { turn, result } = await openActivity(server)
    update(server)
    server.detail.eventCursor++
    server.navigation.eventCursor++

    await rejectBeforeDetails(server, turn, result)
  })
}

test("older results reject forged keys and newly private output", posix, async (t) => {
  const server = await connect(t)
  const { turn, result } = await openActivity(server)
  const { client, entries } = server
  const forged = result.slice(0, -1) + (result.endsWith("0") ? "1" : "0")
  await assert.rejects(client.open(forged))

  entries[1].payload.content[0].content.annotations.audience = ["assistant"]
  await assert.rejects(client.open(result))
  const activity = await client.open(turn)
  const label = activity.steps[0].labels[1]
  assert.equal(label.text, "Read notes.txt")
  assert.equal(label.result, undefined)
})

async function openActivity(server) {
  const line = await prepend(server)
  assert.equal(line.user, false)
  assert.equal(line.detail, server.key)
  const result = await resultLink(server.client, line.detail)
  await assertOutput(server.client, result)
  return { turn: line.detail, result }
}

async function prepend({ client, tail, item }) {
  const older = await client.open("history:" + sessionId + ":" + tail.before)
  const line = older.lines.find((row) => row.message === item.id)
  assert.equal(line?.position, item.sequence)
  return line
}

async function resultLink(client, turn) {
  const activity = await client.open(turn)
  assert.equal(activity.route, turn)
  assert.equal(activity.ok, true)
  const label = activity.steps[0].labels[1]
  assert.equal(label.text, "Read notes.txt")
  assert.ok(label.result?.startsWith(turn + ":"))
  return label.result
}

async function assertOutput(client, result) {
  assert.deepEqual(await client.open(result), {
    route: result,
    ok: true,
    output: "Plant basil in spring.",
    truncated: false
  })
}

async function rejectBeforeDetails({ client, requests, details }, ...keys) {
  const start = requests.length
  for (const key of keys) await assert.rejects(client.open(key))
  assert.equal(requests.includes(details, start), false)
}

async function connect(t) {
  const server = await historyServer(t, { count: 16 })
  const item = server.items[5]
  item.hasDetails = true
  const key = turnKey(item, item.revision)
  const routes = installActivityRoutes(server, item)
  const client = await managedClient(server.home, "read-only")
  t.after(() => client.close())

  const tail = await client.open(sessionId)
  assert.ok(tail.history_first > item.sequence)
  return { ...server, ...routes, client, tail, item, key }
}

function installActivityRoutes({ routes, detail }, item) {
  const recheck = transcript + "?limit=1&before=" + (item.sequence + 1)
  const details = transcript + "/" + item.id + "/details?after=latest"
  const entries = [
    readEntry(item, 7, "plants.txt", "Basil"),
    readEntry(item, 9, "notes.txt", "Plant basil in spring.")
  ]
  const activity = { itemId: item.id, revision: item.revision, entries }
  routes[details] = () => ({
    status: 200,
    body: { ...activity, eventCursor: detail.eventCursor }
  })
  routes[recheck] = () => ({
    status: 200,
    body: {
      items: [item],
      nextBefore: String(item.sequence),
      nextAfter: "after:" + item.sequence,
      hasMore: true,
      hasNewer: true,
      eventCursor: detail.eventCursor,
      stateUpdates: detail.stateUpdates,
      setupActivities: detail.setupActivities,
      pendingPlanApproval: detail.pendingPlanApproval,
      backgroundTasks: detail.backgroundTasks,
      usage: detail.session.usage
    }
  })
  return { recheck, details, entries }
}

function readEntry(item, position, file, text) {
  const toolCallId = "read-" + position
  const revision = position + 1
  const content = { type: "text", text, annotations: { audience: ["user"] } }
  return {
    key: "tool:" + toolCallId,
    position,
    revision,
    payload: {
      sessionUpdate: "tool_call",
      sessionId,
      chatItemId: item.id,
      toolCallId,
      isSnapshot: true,
      statePosition: position,
      stateRevision: revision,
      kind: "read",
      title: "Read " + file,
      status: "completed",
      content: [{ type: "content", content }]
    }
  }
}
