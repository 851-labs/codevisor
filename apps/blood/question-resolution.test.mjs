import assert from "node:assert/strict"
import { test } from "node:test"

import { later, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { questionId, questionServer } from "./question-server.mjs"
import { worktree } from "./worktree.mjs"

const path = "/v1/sessions/" + sessionId
const cancelled = { outcome: "cancelled" }
const response = { status: 202, body: { questionId, ...cancelled } }
const followup = {
  id: "queued-1",
  sessionId,
  text: "Later",
  createdAt: later,
  updatedAt: later,
  origin: "user"
}
const end = "2026-04-13T17:11:02.000Z"

async function interactive(t) {
  const server = await questionServer(t)
  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const { question } = await client.open(sessionId)
  assert.ok(question?.ticket)
  server.respond(response)
  return { ...server, client, ticket: question.ticket }
}

function resolved(detail) {
  const asked = detail.items.at(-1)
  asked.interactions[0].answer = cancelled
  const turnId = asked.turnId
  delete asked.turnId
  asked.updatedAt = end
  detail.items.push({
    id: "70a2b258-7df1-447a-8617-b307a473aeed",
    sessionId,
    sequence: asked.sequence + 1,
    role: "assistant",
    text: "",
    turnId,
    startedAt: end,
    createdAt: end,
    endedAt: end,
    updatedAt: end,
    stopReason: "end_turn",
    isGenerating: false,
    hasDetails: false,
    revision: 2
  })
  mirrorTranscript(detail)
  detail.eventCursor += 2
  delete detail.pendingQuestion
  detail.session.sidebarState = "idle"
  detail.session.actionRequired = false
  delete detail.session.actionRequiredKind
}

function catchUp({ navigation, detail }) {
  navigation.sessions[0] = structuredClone(detail.session)
  navigation.eventCursor++
}

test("after a question resolves the reader keeps polling until navigation has caught up", async (t) => {
  const { client, detail } = await interactive(t)
  resolved(detail)
  const waiting = await client.open(sessionId)
  assert.equal(waiting.ticket, undefined)
  assert.equal(waiting.question, undefined)
  assert.equal(waiting.following, true)
})

test("a cancelled question ending with an empty resumed section permits one new prompt", async (t) => {
  const server = await interactive(t)
  const { client, detail, ticket } = server
  assert.equal((await client.answer({ ticket, ...cancelled })).ok, true)
  resolved(detail)
  catchUp(server)
  const idle = await client.open(sessionId)
  assert.equal(idle.following, false)
  assert.ok(idle.ticket)
  assert.notEqual(idle.ticket, ticket)
  const input = { session: sessionId, ticket: idle.ticket, text: "Go on", retry: false }
  assert.equal(await client.submit(input), "accepted")
  assert.equal(await client.submit(input), "accepted")
  assert.deepEqual(server.writes(), [
    "POST " + path + "/questions/" + encodeURIComponent(questionId) + "/answer",
    "POST " + path + "/prompt"
  ])
})

test("an unexplained empty response or a different turn does not reopen Send", async (t) => {
  const server = await interactive(t)
  const { client, detail } = server
  resolved(detail)
  catchUp(server)
  const asked = detail.items.at(-2)
  asked.turnId = "someone-else"
  assert.equal((await client.open(sessionId)).ticket, undefined)
  delete asked.turnId
  asked.updatedAt = later
  assert.equal((await client.open(sessionId)).ticket, undefined)
  asked.updatedAt = end
  delete asked.interactions[0].answer
  assert.equal((await client.open(sessionId)).ticket, undefined)
  delete asked.interactions
  assert.equal((await client.open(sessionId)).ticket, undefined)
})

test("a user follow-up waiting behind the active question does not prevent answering", async (t) => {
  const server = await interactive(t)
  const { detail, pages, client, ticket } = server
  detail.promptQueue = [followup]
  pages.set(path + "/queue", [followup])
  const body = { questionId, outcome: "answered" }
  server.respond({ status: 202, body })
  const action = {
    ticket,
    outcome: "answered",
    answers: [
      { question: 0, options: [1] },
      { question: 1, options: [], other: "Montréal" }
    ]
  }
  assert.equal((await client.answer(action)).ok, true)
  assert.deepEqual(detail.promptQueue, [followup])
  assert.equal(server.bodies.length, 1)
  assert.doesNotMatch(JSON.stringify(server.bodies[0]), /Later/)
})

test("answer preflight rejects changed, foreign, ambiguous and agent queue entries", async (t) => {
  const server = await interactive(t)
  const { detail, pages, client } = server
  for (const queue of [
    [followup],
    [{ ...followup, sessionId: "other" }],
    [followup, followup],
    [{ ...followup, origin: "system" }],
    [{ ...followup, steered: true }],
    [{ ...followup, attribution: {} }]
  ]) {
    pages.set(path + "/queue", queue)
    detail.promptQueue = queue[0] === followup && queue.length === 1 ? [] : queue
    const { question } = await client.open(sessionId)
    assert.equal((await client.answer({ ticket: question.ticket, ...cancelled })).ok, false)
  }
  assert.deepEqual(server.writes(), [])
})

test("the selected answer preserves a literal format option and emoji exactly once", async (t) => {
  const server = await interactive(t)
  server.respond({ status: 202, body: { questionId, outcome: "answered" } })
  const answer = await server.client.answer({
    ticket: server.ticket,
    outcome: "answered",
    answers: [{ question: 1, options: [], other: "  --format=json 👩🏽‍💻  " }]
  })
  assert.equal(answer.ok, true)
  assert.equal(server.bodies.length, 1)
  assert.deepEqual(server.bodies[0].answers["city-field-92"].answers, ["--format=json 👩🏽‍💻"])
})

test("typed answers retain emoji without making invisible or hidden content publishable", async (t) => {
  const server = await interactive(t)
  const { client, ticket } = server
  const submit = (other) =>
    client.answer({ ticket, outcome: "answered", answers: [{ question: 1, options: [], other }] })
  server.respond({ status: 202, body: { questionId, outcome: "answered" } })
  for (const value of ["pass✨word", "<codevisor-event>", "Bad\u200b", "<co👩🏽‍💻devisor>"]) {
    assert.equal((await submit(value)).ok, false)
  }
  assert.equal((await submit("Switch ✨ 👩🏽‍💻")).ok, true)
  assert.deepEqual(server.bodies[0].answers["city-field-92"].answers, ["Switch ✨ 👩🏽‍💻"])
})
