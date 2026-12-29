import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { questionServer, replaceQuestion } from "./question-server.mjs"
import { projectQuestion } from "./question.mjs"
import { worktree } from "./worktree.mjs"

const tuple = (id, n = 0) => JSON.stringify(["request_user_input_async", id, n])
const ask = (id = "call_a", n = 0) => ({
  id: tuple(id, n),
  allowsOther: true,
  question: "Which color?",
  options: [{ label: "Red" }, { label: "Blue" }]
})
const second = { ...ask("call_b", 1), question: "What size?", options: [] }
const pick = (ticket) => ({ ticket, outcome: "answered", answers: [{ question: 0, options: [1] }] })
const submitted = { status: 202, body: { questionId: "call_a", outcome: "answered" } }

function offered(detail, questions = [ask()], other = {}) {
  replaceQuestion(detail, {
    sessionUpdate: "question",
    serverId: detail.session.serverId,
    questionId: "call_a",
    questions,
    ...other
  })
}

test("Codex asynchronous questions must all have canonical, ordered IDs and provider fields", async (t) => {
  const fixture = await questionServer(t)
  const detail = JSON.parse(JSON.stringify(fixture.detail))
  offered(detail, [ask(), ask("call_a", 2), second])
  const projected = projectQuestion(detail)
  assert.ok(projected)
  assert.equal(projected.wire.growing, true)
  assert.doesNotMatch(JSON.stringify(projected.wire), /request_user_input_async|call_[ab]/)
  for (const change of [
    { id: "layout" },
    { id: "request_user_input_async" },
    { id: tuple("another") },
    { id: tuple("call_a", -1) },
    { id: tuple("call_a", "0") },
    { id: tuple("call_a").replace(",", ", ") },
    { id: tuple("browser-setup:1") },
    { allowsOther: false },
    { header: "Auth" },
    { multiSelect: true },
    { isApproval: true },
    { isSecret: true },
    { options: [{ label: "Red", description: "More" }] },
    { options: [{ label: "Allow" }] },
    { question: "Enter your SSN" }
  ]) {
    offered(detail, [{ ...ask(), ...change }, second])
    assert.equal(projectQuestion(detail), undefined, JSON.stringify(change))
  }
  for (const questions of [
    [ask(), { ...second, id: "size" }],
    [ask(), ask()],
    [ask("call_a", 3), ask("call_a", 2)],
    [ask(), second, ask("call_a", 3)],
    [ask(), ask("plugin-setup:example")],
    [ask(), { ...second, question: "Enter a password" }]
  ]) {
    offered(detail, questions)
    assert.equal(projectQuestion(detail), undefined)
  }
  offered(detail, [ask()], { autoResolutionMs: 500 })
  assert.equal(projectQuestion(detail), undefined)
})

test("an asynchronous addition preserves the first answer's identity but retires both old actions", async (t) => {
  const server = await questionServer(t)
  const { detail } = server
  offered(detail)
  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const first = (await client.open(sessionId)).question
  assert.equal(first.questions.length, 1)
  offered(detail, [ask(), second])
  const current = (await client.open(sessionId)).question
  assert.equal(current.continuation, first.ticket)
  assert.notEqual(current.ticket, first.ticket)
  assert.equal((await client.answer(pick(first.ticket))).ok, false)
  assert.equal((await client.answer({ ticket: first.ticket, outcome: "cancelled" })).ok, false)
  assert.deepEqual(server.writes(), [])
  server.respond(submitted, { request: "call_a" })
  const action = pick(current.ticket)
  action.answers.push({ question: 1, options: [], other: "Medium" })
  assert.equal((await client.answer(action)).ok, true)
  assert.deepEqual(server.writes(), ["POST /v1/sessions/" + sessionId + "/questions/call_a/answer"])
  assert.deepEqual(server.bodies[0].answers, {
    [tuple("call_a")]: { answers: ["Blue"] },
    [tuple("call_b", 1)]: { answers: ["Medium"] }
  })
})

test("a changed label or turn cannot inherit an answer from an earlier asynchronous card", async (t) => {
  const server = await questionServer(t)
  const { detail } = server
  offered(detail)
  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const first = (await client.open(sessionId)).question
  offered(detail, [{ ...ask(), question: "Which view?" }, second])
  const changed = (await client.open(sessionId)).question
  assert.notEqual(changed.ticket, first.ticket)
  assert.equal(changed.continuation, undefined)
  detail.items.at(-1).turnId = "another-turn"
  offered(detail, [...detail.pendingQuestion.questions, ask("call_c")])
  const replaced = (await client.open(sessionId)).question
  assert.notEqual(replaced.ticket, changed.ticket)
  assert.equal(replaced.continuation, undefined)
  assert.deepEqual(server.writes(), [])
})

test("a queue read failure allows one explicit retry with the same answer draft", async (t) => {
  const server = await questionServer(t)
  const { detail, pages } = server
  offered(detail)
  const client = await worktree(server.root, { live: true })
  t.after(() => client.close())
  const first = (await client.open(sessionId)).question
  const queue = "/v1/sessions/" + sessionId + "/queue"
  pages.delete(queue)
  server.routes["GET " + queue] = () => ({ status: 503, body: {} })
  assert.equal((await client.answer(pick(first.ticket))).ok, false)
  assert.deepEqual(server.writes(), [])
  pages.set(queue, [])
  const next = (await client.open(sessionId)).question
  assert.equal(next.continuation, first.ticket)
  assert.notEqual(next.ticket, first.ticket)
  server.respond(submitted, { request: "call_a" })
  assert.equal((await client.answer(pick(next.ticket))).ok, true)
  assert.equal(server.bodies.length, 1)
})
