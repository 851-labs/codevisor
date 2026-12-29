import assert from "node:assert/strict"
import { test } from "node:test"

import { later, mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { page as questionPage } from "./question-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const cancel = "POST /v1/sessions/" + sessionId + "/cancel"
const accepted = { status: 202, body: { cancelled: true } }
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

async function connect(t, items = [], response = accepted) {
  const bodies = []
  const routes = {
    [cancel](body) {
      bodies.push(body)
      return response
    }
  }
  const server = await queuedServer(t, { items, routes })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client, bodies }
}

async function stopRequest(client) {
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.match(page.stop_ticket, /^\S+$/)
  return { session: sessionId, ticket: page.stop_ticket }
}

function assertOneCancel({ writes, bodies }) {
  assert.deepEqual(writes(), [cancel])
  assert.equal(bodies.length, 1)
  const { clientActionId } = bodies[0]
  assert.match(clientActionId, uuid)
  assert.deepEqual(bodies[0], { clientActionId })
}

function assertRejected(reply) {
  assert.equal(reply.route, "@stop")
  assert.equal(reply.ok, false)
}

for (const [state, items] of [
  ["an empty queue", []],
  ["a pending message", ["Review the tests."]],
  ["a steered message", [{ text: "Check the parser.", steered: true }]]
]) {
  test("Stop accepts a 202 cancellation with " + JSON.stringify(state), posixOnly, async (t) => {
    const server = await connect(t, items)
    const request = await stopRequest(server.client)
    const reply = await server.client.stop(request)
    assert.deepEqual(reply, { route: "@stop", ok: true, ticket: request.ticket })
    assertOneCancel(server)
  })
}

for (const [reason, response] of [
  ["200", { status: 200, body: accepted.body }],
  ["201", { status: 201, body: accepted.body }],
  ["204", { status: 204 }],
  ["409", { status: 409, body: accepted.body }],
  ["503", { status: 503, body: accepted.body }],
  ["missing confirmation", { status: 202, body: {} }],
  ["negative confirmation", { status: 202, body: { cancelled: false } }],
  ["a string flag", { status: 202, body: { cancelled: "true" } }],
  ["extra fields", { status: 202, body: { cancelled: true, sessionId } }],
  ["a lost response", { disconnect: true }]
]) {
  test("Stop rejects " + JSON.stringify(reason) + " without retrying", posixOnly, async (t) => {
    const server = await connect(t, [], response)
    const request = await stopRequest(server.client)
    assertRejected(await server.client.stop({ ...request }))
    assertOneCancel(server)
    assertRejected(await server.client.stop(request))
    assert.deepEqual(server.writes(), [cancel])
  })
}

test("concurrent and later calls consume one Stop ticket only once", posixOnly, async (t) => {
  const server = await connect(t)
  const { client } = server
  const request = await stopRequest(client)
  const replies = await Promise.all([client.stop({ ...request }), client.stop({ ...request })])
  assert.deepEqual(
    replies.map((reply) => reply.ok),
    [true, false]
  )
  assertRejected(await client.stop(request))
  assertOneCancel(server)
})

function advanceQueue(server) {
  const { queue, detail } = server
  const [prompt, answer] = detail.items
  const { id: messageId, text } = queue.shift()
  const sequence = answer.sequence + 1
  const user = { ...prompt, id: "next-user", messageId, text, sequence, createdAt: later }
  const next = {
    ...answer,
    id: "next-answer",
    messageId: "next-reply",
    turnId: "provider-turn-next",
    sequence: sequence + 1,
    createdAt: later,
    startedAt: later,
    text: "Checking now."
  }
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
  detail.items.push(user, next)
  detail.nextAfter = "after:" + next.sequence
  detail.promptQueue = structuredClone(queue)
  setSession(server, { workingStartedAt: later })
  mirrorTranscript(detail)
}

for (const [change, items, update] of [
  ["a new provider turn", [], ({ detail }) => (detail.items.at(-1).turnId = "replacement")],
  ["an agent switch", [], (server) => setSession(server, { agentSessionId: "other-thread" })],
  ["the queue advancing", ["Check the parser.", "Then review."], advanceQueue]
]) {
  test("an old Stop ticket cannot cancel after " + change, posixOnly, async (t) => {
    const server = await connect(t, items)
    const request = await stopRequest(server.client)
    update(server)
    server.detail.eventCursor++
    server.navigation.eventCursor++

    assertRejected(await server.client.stop(request))
    assert.deepEqual(server.writes(), [])
    const fresh = await stopRequest(server.client)
    assert.notEqual(fresh.ticket, request.ticket)
  })
}

function askQuestion(server) {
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
}

function finishTurn(server) {
  setSession(server, { sidebarState: "idle", workingStartedAt: undefined })
  const answer = server.detail.items.at(-1)
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
}

for (const [state, update] of [
  ["waiting for an answer", askQuestion],
  ["idle", finishTurn]
]) {
  test("Stop is blocked and withheld when the chat is " + state, posixOnly, async (t) => {
    const server = await connect(t)
    const request = await stopRequest(server.client)
    update(server)
    mirrorTranscript(server.detail)
    server.detail.eventCursor++
    server.navigation.eventCursor++

    assertRejected(await server.client.stop(request))
    const page = await server.client.open(sessionId)
    assert.equal(page.ok, true)
    if (update === askQuestion) assert.ok(page.question)
    assert.ok(!page.stop_ticket)
    assert.deepEqual(server.writes(), [])
  })
}

test("read-only clients cannot obtain or use a Stop ticket", posixOnly, async (t) => {
  const server = await connect(t)
  const request = await stopRequest(server.client)
  const reader = await managedClient(server.home, "read-only")
  t.after(() => reader.close())
  const page = await reader.open(sessionId)
  assert.equal(page.ok, true)
  assert.ok(!page.stop_ticket)
  if (reader.stop) assertRejected(await reader.stop(request))
  assert.deepEqual(server.writes(), [])
})

test(
  "Stop waits for the same provider after a steer creates a new section",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { client, detail } = server
    const request = await stopRequest(client)
    const result = await client.stop(request)
    assert.ok(result.ok)
    const [prompt, answer] = detail.items
    const now = { ...answer, id: "continued", sequence: 4, createdAt: later, startedAt: later }
    Object.assign(answer, { isGenerating: false, endedAt: later })
    delete answer.turnId
    detail.items.push(
      { ...prompt, id: "steered", messageId: "direction", sequence: 3, createdAt: later },
      now
    )
    setSession(server, { workingStartedAt: later })
    detail.eventCursor++
    server.navigation.eventCursor++
    mirrorTranscript(detail)
    const same = await client.open(sessionId)
    assert.equal(same.stopping, true)
    assert.ok(!same.stop_ticket)
    assertOneCancel(server)
  }
)

test("Stop works while a goal and other background work are active", posixOnly, async (t) => {
  const server = await connect(t)
  server.detail.goal = { status: "active" }
  server.detail.backgroundTasks = [
    { id: "shell-1", description: "bun run dev", status: "running", taskType: "shell" }
  ]
  const request = await stopRequest(server.client)
  assert.ok((await server.client.stop(request)).ok)
  assertOneCancel(server)
})

test(
  "a filtered queue preview does not obscure an independently verified Stop",
  posixOnly,
  async (t) => {
    const server = await connect(t, ["Check [x]: parser"])
    const request = await stopRequest(server.client)
    const page = await server.client.open(sessionId)
    assert.equal(page.prompts, undefined)
    assert.ok((await server.client.stop(request)).ok)
    assertOneCancel(server)
  }
)

test(
  "Stop requires a user prompt or resolved continuations at a verified page boundary",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { detail, client } = server
    const [prompt, answer] = detail.items
    const earlier = {
      ...answer,
      sequence: 1,
      id: "part",
      isGenerating: false,
      endedAt: later,
      stopReason: "end_turn"
    }
    delete earlier.turnId
    Object.assign(answer, { startedAt: later })
    setSession(server, { workingStartedAt: later })
    detail.items = [earlier, answer]
    mirrorTranscript(detail)
    assert.ok(!(await client.open(sessionId)).stop_ticket)
    detail.hasMore = true
    detail.nextBefore = "1"
    assert.ok(!(await client.open(sessionId)).stop_ticket)
    delete earlier.stopReason
    earlier.interactions = [{ kind: "question", id: "consent", answer: { outcome: "answered" } }]
    mirrorTranscript(detail)
    const r = await stopRequest(client)
    detail.items = [{ ...prompt, sequence: 1, id: "other" }, answer]
    detail.hasMore = false
    delete detail.nextBefore
    mirrorTranscript(detail)
    assertRejected(await client.stop(r))
    assert.deepEqual(server.writes(), [])
  }
)
