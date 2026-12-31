import assert from "node:assert/strict"
import { test } from "node:test"

import { childId, fernAgents, nestedId } from "./bot-agent-fixture.mjs"
import { createdAt, mirrorTranscript } from "./delivery-fixture.mjs"
import { changeSpec, claudeForm, detail, first, owner } from "./question-fixture.mjs"
import { permissionId, replaceQuestion } from "./question-server.mjs"
import { projectQuestion, uuidV4 } from "./question.mjs"
import { managedClient, worktree } from "./worktree.mjs"

function state(room, fields) {
  Object.assign(room.summary, fields)
  Object.assign(room.session, fields)
}

function working(room) {
  state(room, { sidebarState: "inProgress", workingStartedAt: createdAt })
  Object.assign(owner(room.detail), {
    turnId: "provider-turn",
    startedAt: createdAt,
    isGenerating: true
  })
  mirrorTranscript(room.detail)
}

function waiting(room, form = detail()) {
  state(room, {
    sidebarState: "waitingForUser",
    actionRequired: true,
    actionRequiredKind: "question"
  })
  room.detail.items[1] = { ...owner(form), sessionId: room.session.id }
  room.detail.pendingQuestion = form.pendingQuestion
  mirrorTranscript(room.detail)
}

async function rooms(t, mode = "interactive") {
  const sample = await fernAgents(t)
  const { home, root, requests, child, nested } = sample
  let client
  if (process.platform === "win32") client = await worktree(root, { live: mode === "interactive" })
  else client = await managedClient(home, mode)
  t.after(() => client.close())
  await client.open("@bots")
  await client.open("bot:fern")
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  const bodies = []
  for (const room of [child, nested]) {
    sample.fixture.routes["POST " + room.base + "/cancel"] = (body) => {
      bodies.push(body)
      return { status: 202, body: { cancelled: true } }
    }
    sample.fixture.routes["POST " + room.base + "/questions/call%3Alayout%2F2%3Fview%3D1/answer"] =
      (body) => {
        bodies.push(body)
        return { status: 202, body: { questionId: "call:layout/2?view=1", outcome: body.outcome } }
      }
  }
  return { ...sample, client, writes, bodies }
}

async function stopRequest(client, session = childId) {
  const page = await client.open(session)
  assert.match(page.stop_ticket, uuidV4)
  return { session, ticket: page.stop_ticket }
}

async function answerRequest(client, id = childId) {
  const page = await client.open(id)
  assert.match(page.question?.ticket, uuidV4)
  assert.equal(page.question.questions[0].question, "Which layout?")
  assert.doesNotMatch(JSON.stringify(page.question), /provider|call:|questionId|private-account/)
  return { ticket: page.question.ticket, ...first }
}

test("Stop cancels only the nested session working for its direct parent", async (t) => {
  const { client, nested, bodies, writes } = await rooms(t)
  working(nested)
  await client.open(childId)
  const request = await stopRequest(client, nestedId)
  assert.deepEqual(await client.stop(request), { route: "@stop", ok: true, ticket: request.ticket })
  assert.equal((await client.stop(request)).ok, false)
  assert.deepEqual(writes(), ["POST " + nested.base + "/cancel"])
  assert.match(bodies[0].clientActionId, uuidV4)
  assert.deepEqual(Object.keys(bodies[0]), ["clientActionId"])
})

test("Answer targets the child on its parent's checkout without a workspace", async (t) => {
  const { client, child, bodies, writes } = await rooms(t)
  waiting(child)
  assert.equal(child.session.workspaceId, undefined)
  assert.equal(projectQuestion(JSON.parse(JSON.stringify(child.detail))), undefined)
  const request = await answerRequest(client)
  assert.deepEqual(await client.answer(request), { route: "@answer", ok: true })
  assert.equal((await client.answer(request)).ok, false)
  assert.deepEqual(writes(), [
    "POST " + child.base + "/questions/call%3Alayout%2F2%3Fview%3D1/answer"
  ])
  const { clientActionId, ...answer } = bodies[0]
  assert.match(clientActionId, uuidV4)
  assert.deepEqual(answer, { outcome: "answered", answers: { layout: { answers: ["List"] } } })
})

test("a Claude child sharing the bot workspace can dismiss its own ordinary question", async (t) => {
  const { bot, client, nested, fixture, writes } = await rooms(t)
  const form = claudeForm()
  state(nested, { workspaceId: bot.workspaceId, harnessId: form.session.harnessId })
  waiting(nested, form)
  const { questionId } = form.pendingQuestion
  const path = "POST " + nested.base + "/questions/" + questionId + "/answer"
  let payload
  fixture.routes[path] = (body) => {
    payload = body
    return { status: 202, body: { questionId, outcome: "cancelled" } }
  }
  await client.open(childId)
  const { ticket } = await answerRequest(client, nestedId)
  assert.deepEqual(await client.answer({ ticket, outcome: "cancelled" }), {
    route: "@answer",
    ok: true
  })
  assert.deepEqual(writes(), [path])
  assert.match(payload.clientActionId, uuidV4)
  assert.deepEqual(payload, { clientActionId: payload.clientActionId, outcome: "cancelled" })
})

test("a human follow-up remains stoppable but cannot inherit a parent prompt ticket", async (t) => {
  const { client, child, writes } = await rooms(t)
  working(child)
  const request = await stopRequest(client)
  const [prompt] = child.detail.items
  delete prompt.sentByAgentId
  delete prompt.sentByAgentMachineId
  child.detail.eventCursor++
  assert.equal((await client.stop(request)).ok, false)
  assert.deepEqual(writes(), [])
  assert.notEqual((await stopRequest(client)).ticket, request.ticket)
})

test("Stop requires public attribution from the immediate parent on the same server", async (t) => {
  const { client, bot, nested, writes } = await rooms(t)
  working(nested)
  await client.open(childId)
  const { detail: page } = nested
  const [prompt, turn] = page.items
  for (const change of [
    { sentByAgentId: bot.sessionId },
    { sentByAgentMachineId: "remote" },
    { sentByAgentMachineId: undefined },
    { sentByAgentId: undefined },
    { attribution: { kind: "bot" } },
    { origin: "event" },
    { metadata: { visibility: "private" } },
    { initiatedBy: "agent" }
  ]) {
    page.items[0] = { ...prompt, ...change }
    page.eventCursor++
    const reply = await client.open(nestedId)
    assert.equal(reply.ok, true)
    assert.equal(reply.stop_ticket, undefined, JSON.stringify(change))
  }
  page.items[0] = prompt
  turn.sentByAgentId = childId
  turn.sentByAgentMachineId = "local"
  page.eventCursor++
  assert.equal((await client.open(nestedId)).stop_ticket, undefined)
  assert.deepEqual(writes(), [])
})

test("the parent prompt exception does not apply to ordinary chats or queued prompts", async (t) => {
  const { client, child, navigation, detail: ordinary, writes } = await rooms(t)
  const main = { session: ordinary.session, summary: navigation.sessions[0], detail: ordinary }
  working(main)
  working(child)
  const [prompt] = child.detail.items
  child.detail.promptQueue.push({ ...prompt, id: "queued" })
  assert.equal((await client.open(childId)).stop_ticket, undefined)
  await client.open("bot:fern")
  const request = await stopRequest(client, main.session.id)
  Object.assign(ordinary.items[0], { sentByAgentId: childId, sentByAgentMachineId: "local" })
  ordinary.eventCursor++
  assert.equal((await client.stop(request)).ok, false)
  assert.equal((await client.open(main.session.id)).stop_ticket, undefined)
  assert.deepEqual(writes(), [])
})

test("a child cannot expose private, conflicting or already answered questions", async (t) => {
  const { client, child, writes } = await rooms(t)
  waiting(child)
  const page = child.detail
  const clean = structuredClone(page)
  for (const change of [
    (item) => (item.hidden = true),
    (item) => (item.interactions[0].answer = { outcome: "cancelled" }),
    (item) => (item.interactions[0].payload.questions[0].question = "Changed?"),
    () => (page.pendingQuestion.questions[0].isSecret = true),
    () => (page.pendingQuestion.serverId = "remote"),
    () => (page.session.labels = { "codevisor-bot-id": "fern" }),
    () => (page.conversation.at(-1).text = "Different"),
    () => (page.hasNewer = true)
  ]) {
    const cursor = page.eventCursor + 1
    Object.assign(page, structuredClone(clean), { eventCursor: cursor })
    change(owner(page))
    const reply = await client.open(childId)
    assert.equal(reply.question, undefined)
    assert.equal(reply.question_status, "external")
    assert.doesNotMatch(JSON.stringify(reply), /Which layout|call:layout/)
  }
  assert.deepEqual(writes(), [])
})

test("even a recognized command approval stays external in a child", async (t) => {
  const { child, client } = await rooms(t)
  waiting(child)
  state(child, { actionRequiredKind: "approval" })
  replaceQuestion(child.detail, {
    questionId: permissionId,
    sessionUpdate: "question",
    serverId: child.session.serverId,
    message: "pwd",
    questions: [
      {
        id: "approval",
        header: "Command",
        question: "Allow this command to run?",
        allowsOther: false,
        isApproval: true,
        options: ["Allow", "Allow for session", "Deny"].map((label) => ({ label }))
      }
    ]
  })
  const reply = await client.open(childId)
  assert.equal(reply.question, undefined)
  assert.equal(reply.question_status, "external")
  assert.doesNotMatch(JSON.stringify(reply), /pwd|Allow this command/)
})

function changeBeforeWrite(sample, path, change) {
  const value = sample.pages.get(path)
  sample.pages.delete(path)
  let reads = 0
  sample.fixture.routes["GET " + path] = () => {
    const body = structuredClone(value)
    if (++reads === 2) change(body)
    return { status: 200, body }
  }
  return () => assert.equal(reads, 2)
}

function summary(navigation) {
  return navigation.sessions.find((row) => row.id === childId)
}

for (const [name, change] of [
  ["the summary no longer needs input", (nav) => (summary(nav).actionRequired = false)],
  ["the provider changes", (nav) => (summary(nav).agentSessionId = "different")],
  [
    "another chat claims the provider",
    (nav) => {
      const other = nav.sessions.find((row) => row.id === nestedId)
      other.agentSessionId = summary(nav).agentSessionId
    }
  ],
  ["the listing moves backwards", (nav) => nav.eventCursor--],
  [
    "the ancestor detaches",
    (nav) => (nav.sessions.find((row) => row.id === "fern-session").isDetached = true)
  ]
]) {
  test("Answer rechecks navigation before writing when " + name, async (t) => {
    const sample = await rooms(t)
    waiting(sample.child)
    const input = await answerRequest(sample.client)
    const checked = changeBeforeWrite(sample, "/v1/navigation", change)
    assert.deepEqual(await sample.client.answer(input), {
      route: "@answer",
      ok: false,
      reason: "gone"
    })
    checked()
    assert.deepEqual(sample.writes(), [])
  })
}

test("Answer rechecks the complete pending form even when the question ID is reused", async (t) => {
  const sample = await rooms(t)
  waiting(sample.child)
  const input = await answerRequest(sample.client)
  const checked = changeBeforeWrite(sample, sample.child.base, (page) => {
    changeSpec(page, { question: "Which color?" })
    page.eventCursor++
  })
  assert.equal((await sample.client.answer(input)).ok, false)
  checked()
  assert.deepEqual(sample.writes(), [])
})

test("Answer cannot write after the bot is archived during final validation", async (t) => {
  const sample = await rooms(t)
  waiting(sample.child)
  const input = await answerRequest(sample.client)
  const checked = changeBeforeWrite(sample, "/v1/bots", (bots) => {
    bots[0].isArchived = true
  })
  assert.equal((await sample.client.answer(input)).ok, false)
  checked()
  assert.deepEqual(sample.writes(), [])
})

test("Stop rechecks the prompt sender immediately before cancelling", async (t) => {
  const sample = await rooms(t)
  working(sample.child)
  const input = await stopRequest(sample.client)
  const checked = changeBeforeWrite(sample, sample.child.base, (page) => {
    page.items[0].sentByAgentId = nestedId
  })
  assert.deepEqual(await sample.client.stop(input), {
    route: "@stop",
    ok: false,
    reason: "changed"
  })
  checked()
  assert.deepEqual(sample.writes(), [])
})

test("changing rooms retires the previous room's Stop and Answer tickets", async (t) => {
  const { client, child, nested, writes } = await rooms(t)
  working(child)
  waiting(nested)
  const stop = await stopRequest(client)
  const answer = await answerRequest(client, nestedId)
  assert.equal((await client.stop(stop)).ok, false)
  await client.open("bot:fern")
  assert.equal((await client.answer(answer)).ok, false)
  assert.deepEqual(writes(), [])
})

test("read-only rooms never offer interactive tickets for an active child", async (t) => {
  const { client, child, nested, writes } = await rooms(t, "read-only")
  working(child)
  waiting(nested)
  assert.equal((await client.open(childId)).stop_ticket, undefined)
  assert.equal((await client.open(nestedId)).question, undefined)
  assert.deepEqual(writes(), [])
})
