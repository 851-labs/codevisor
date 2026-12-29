import assert from "node:assert/strict"
import { test } from "node:test"

import { later, sessionId, setSession } from "./delivery-fixture.mjs"
import {
  parkQuestion,
  permissionId,
  questionId,
  questionServer,
  replaceQuestion,
  requestPermission,
  sideId
} from "./question-server.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const accepted = { route: "@answer", ok: true }
const receipt = { status: 202, body: { questionId, outcome: "answered" } }
const answered = {
  outcome: "answered",
  answers: {
    "view-field-81": { answers: ["Grid"] },
    "city-field-92": { answers: ["Montréal"] }
  }
}
const questionText = /Which view\?|Compact rows|Which city\?|"Layout"|"Grid"|"List"|Montréal/
const managed = { skip: process.platform === "win32" }

async function connect(t, opening) {
  const client = await opening
  t.after(() => client.close())
  return client
}

async function liveChat(t, options) {
  const server = await questionServer(t, options)
  const client = await connect(t, worktree(server.root, { live: true }))
  return { ...server, client }
}

function submit(ticket) {
  return {
    ticket,
    outcome: "answered",
    answers: [
      { question: 0, options: [1] },
      { question: 1, options: [], other: "Montréal" }
    ]
  }
}

function cancel(ticket) {
  return { ticket, outcome: "cancelled" }
}

function publicData(value) {
  const wire = JSON.stringify(value)
  assert.ok(!wire.includes(permissionId))
  assert.doesNotMatch(wire, /call(:|%3A)View|view-field-|city-field-|provider-(text|turn)-/)
  assert.doesNotMatch(wire, /native-thread|side-thread|private-account|pendingQuestion/)
  assert.doesNotMatch(wire, /interactions|autoResolutionMs|questionId|isSecret|Choose a place\./)
  assert.doesNotMatch(wire, /Grant the requested permissions\?|"Allow"|"Deny"|"Permissions"/)
}

async function offered(client, id = sessionId) {
  const reply = await client.open(id)
  assert.equal(reply.ok, true)
  assert.equal(reply.route, id)
  assert.equal(reply.ticket, undefined)
  publicData(reply)
  const { question, ...rest } = reply
  assert.doesNotMatch(JSON.stringify(rest), questionText)
  const ticket = question?.ticket
  assert.match(ticket, /^\S+$/)
  assert.notEqual(ticket, id)
  assert.deepEqual(question, {
    ticket,
    message: "",
    questions: [
      {
        header: "Layout",
        question: "Which view?",
        multi_select: false,
        allows_other: false,
        options: [
          { label: "List", hint: "Compact rows" },
          { label: "Grid", hint: "" }
        ]
      },
      { header: "", question: "Which city?", multi_select: false, allows_other: true, options: [] }
    ]
  })
  return ticket
}

function noQuestion(reply) {
  assert.equal(reply.ok, true)
  assert.equal(reply.route, sessionId)
  assert.equal(reply.question, undefined)
  assert.equal(reply.ticket, undefined)
  publicData(reply)
  assert.doesNotMatch(JSON.stringify(reply), questionText)
}

function refused(reply) {
  assert.equal(reply.route, "@answer")
  assert.equal(reply.ok, false)
  publicData(reply)
  assert.doesNotMatch(JSON.stringify(reply), questionText)
}

function onePost(server, expected, id = sessionId) {
  const route = "POST /v1/sessions/" + id + "/questions/call%3AView%2F7%3Fpart%3D2/answer"
  assert.deepEqual(server.writes(), [route])
  assert.equal(server.bodies.length, 1)
  const [{ clientActionId, ...body }] = server.bodies
  assert.match(clientActionId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  assert.deepEqual(body, expected)
}

test("refresh preserves the public question and racing submissions send one answer", async (t) => {
  const server = await liveChat(t)
  const { client, detail } = server
  const ticket = await offered(client)
  server.navigation.eventCursor++
  detail.eventCursor++
  detail.items.at(-1).revision++
  assert.equal(await offered(client), ticket)
  assert.deepEqual(server.writes(), [])

  server.respond(receipt)
  const replies = await Promise.all([client.answer(submit(ticket)), client.answer(submit(ticket))])
  assert.deepEqual(
    replies.filter((reply) => reply.ok),
    [accepted]
  )
  refused(replies.find((reply) => !reply.ok))
  refused(await client.answer(cancel(ticket)))
  onePost(server, answered)
})

for (const [status, result] of [
  ["accepted", receipt],
  ["uncertain", { disconnect: true }]
]) {
  test(
    JSON.stringify(status) +
      " answers stay locked through a delayed refresh until the question resolves",
    async (t) => {
      const server = await liveChat(t)
      const { client, detail, navigation } = server
      const ticket = await offered(client)
      server.respond(result)
      const posted = await client.answer(submit(ticket))
      assert.equal(posted.ok, status === "accepted")
      const first = await client.open(sessionId)
      assert.equal(first.question_status, status)
      assert.equal(first.question.ticket, ticket)
      publicData(first)
      navigation.sessions[0].actionRequired = false
      noQuestion(await client.open(sessionId))
      navigation.sessions[0].actionRequired = true
      detail.eventCursor++
      const refreshed = await client.open(sessionId)
      assert.equal(refreshed.question_status, status)
      refused(await client.answer(submit(refreshed.question.ticket)))
      refused(await client.answer(cancel(ticket)))
      onePost(server, answered)
      detail.items.at(-1).interactions[0].answer = answered
      delete detail.pendingQuestion
      setSession(server, { sidebarState: "inProgress", actionRequired: false })
      delete detail.session.actionRequiredKind
      delete navigation.sessions[0].actionRequiredKind
      navigation.eventCursor++
      detail.eventCursor++
      const done = await client.open(sessionId)
      noQuestion(done)
      assert.equal(done.question_status, undefined)
      assert.equal(done.following, true)
    }
  )
}

test("preflight fails safely on transient missing navigation and a refresh can restore a usable question", async (t) => {
  const server = await liveChat(t)
  const { client, navigation } = server
  const ticket = await offered(client)
  navigation.sessions[0].actionRequired = false
  refused(await client.answer(submit(ticket)))
  navigation.sessions[0].actionRequired = true
  const refreshed = (await client.open(sessionId)).question
  assert.notEqual(refreshed.ticket, ticket)
  assert.equal(refreshed.continuation, ticket)
  server.respond(receipt)
  assert.deepEqual(await client.answer(submit(refreshed.ticket)), accepted)
  onePost(server, answered)
})

test("identical provider requests in two tabs stay bound to their own session", async (t) => {
  const server = await liveChat(t, { side: true })
  const { client } = server
  const side = await offered(client, sideId)
  const main = await offered(client)
  assert.notEqual(side, main)

  server.respond({ status: 202, body: { questionId, outcome: "cancelled" } }, { id: sideId })
  assert.deepEqual(await client.answer(cancel(side)), accepted)
  onePost(server, { outcome: "cancelled" }, sideId)
})

test("an unseen unanswered replacement with the same text needs a new ticket", async (t) => {
  const server = await liveChat(t)
  const { client, detail } = server
  const old = await offered(client)
  const next = structuredClone(detail.pendingQuestion)
  next.questions[0].id = "view-field-82"
  replaceQuestion(detail, next)

  refused(await client.answer(submit(old)))
  assert.deepEqual(server.writes(), [])
  const current = await offered(client)
  assert.notEqual(current, old)
  refused(await client.answer(cancel(old)))

  server.respond(receipt)
  assert.deepEqual(await client.answer(submit(current)), accepted)
  onePost(server, {
    outcome: "answered",
    answers: {
      "view-field-82": { answers: ["Grid"] },
      "city-field-92": { answers: ["Montréal"] }
    }
  })
})

test("a replacement request cannot be dismissed with the previous ticket", async (t) => {
  const server = await liveChat(t)
  const { client, detail } = server
  const old = await offered(client)
  replaceQuestion(detail, { ...detail.pendingQuestion, questionId: "call:View/8?part=2" })
  const current = await offered(client)
  assert.notEqual(current, old)

  refused(await client.answer(cancel(old)))
  assert.deepEqual(server.writes(), [])
})

test("a question resolved elsewhere leaves no answer data or usable ticket", async (t) => {
  const server = await liveChat(t)
  const { client, detail, navigation } = server
  const ticket = await offered(client)
  detail.items.at(-1).interactions[0].answer = answered
  delete detail.pendingQuestion
  setSession(server, { sidebarState: "inProgress", actionRequired: false })
  delete detail.session.actionRequiredKind
  delete navigation.sessions[0].actionRequiredKind
  navigation.eventCursor++
  detail.eventCursor++

  refused(await client.answer(submit(ticket)))
  noQuestion(await client.open(sessionId))
  assert.deepEqual(server.writes(), [])
})

function makeSecret({ detail }) {
  const pending = structuredClone(detail.pendingQuestion)
  pending.questions[1].isSecret = true
  replaceQuestion(detail, pending)
}

function addProviderMessage({ detail }) {
  const pending = { ...detail.pendingQuestion, message: "Choose a place." }
  delete pending.autoResolutionMs
  replaceQuestion(detail, pending)
}

for (const [request, change] of [
  ["a secret page", makeSecret],
  ["a pause marker alone", (s) => (s.detail.items.at(-1).stopKind = "pausedForUpdate")],
  ["a question paused for an update", (s) => parkQuestion(s, "pausedForUpdate")],
  ["an interrupted parked question", (s) => parkQuestion(s, "interrupted")],
  ["a permission request", requestPermission],
  ["an unverified provider", (s) => setSession(s, { harnessId: "pi" })],
  ["a question without a source server", (s) => delete s.detail.pendingQuestion.serverId],
  ["a question without a turn ID", (s) => delete s.detail.items.at(-1).turnId],
  ["an ambiguous provider message", addProviderMessage],
  ["a mismatched public copy", (s) => (s.detail.conversation.at(-1).messageId = "different")]
]) {
  test(request + " gets no ticket and cannot be dismissed by a stale one", async (t) => {
    const server = await liveChat(t)
    const ticket = await offered(server.client)
    change(server)
    refused(await server.client.answer(cancel(ticket)))
    noQuestion(await server.client.open(sessionId))

    const fresh = await connect(t, worktree(server.root, { live: true }))
    noQuestion(await fresh.open(sessionId))
    publicData(fresh.snapshot)
    assert.doesNotMatch(JSON.stringify(fresh.snapshot), questionText)
    assert.deepEqual(server.writes(), [])
  })
}

for (const [identity, change] of [
  ["machine", (s) => (s.info.machineId = "another-machine")],
  ["pane", (s) => (s.navigation.panes[0].id = "another-pane")],
  ["checkout", (s) => (s.navigation.checkouts[0].createdAt = later)],
  ["session", (s) => setSession(s, { createdAt: later })],
  ["provider thread", (s) => setSession(s, { agentSessionId: "another-thread" })],
  ["owning turn", (s) => (s.detail.items.at(-1).turnId = "provider-turn-new")],
  ["navigation owner", (s) => (s.navigation.sessions[0].agentSessionId = "another-thread")]
]) {
  test("a changed " + identity + " blocks an answer before posting", async (t) => {
    const server = await liveChat(t)
    const ticket = await offered(server.client)
    change(server)
    server.navigation.eventCursor++
    refused(await server.client.answer(submit(ticket)))
    assert.deepEqual(server.writes(), [])
  })
}

test("foreign tickets and caller-supplied question IDs cannot route an answer", async (t) => {
  const server = await liveChat(t)
  const other = await connect(t, worktree(server.root, { live: true }))
  const ticket = await offered(server.client)
  assert.notEqual(await offered(other), ticket)

  refused(await other.answer(submit(ticket)))
  refused(await server.client.answer({ ...submit(ticket), questionId: "other" }))
  assert.deepEqual(server.writes(), [])
})

test("read-only worktrees never offer or post an answer", async (t) => {
  const server = await liveChat(t)
  await offered(server.client)
  for (const options of [{}, { frame: {} }, { manageHarnesses: true }]) {
    const reader = await connect(t, worktree(server.root, options))
    assert.equal(reader.answer, undefined)
    noQuestion(await reader.open(sessionId))
  }
  assert.deepEqual(server.writes(), [])
})

test("only the interactive managed client can answer an active question", managed, async (t) => {
  const server = await questionServer(t, { managed: true })
  const reader = await connect(t, managedClient(server.home, "read-only"))
  assert.equal(reader.answer, undefined)
  noQuestion(await reader.open(sessionId))
  assert.deepEqual(server.writes(), [])

  const client = await connect(t, managedClient(server.home, "interactive"))
  const ticket = await offered(client)
  server.respond(receipt)
  assert.deepEqual(await client.answer(submit(ticket)), accepted)
  onePost(server, answered)
})

const gone = { status: 409, body: { error: "No pending question: " + questionId } }
const wrongId = { status: 202, body: { questionId: "other", outcome: "answered" } }
for (const [name, response, reason, change] of [
  ["no pending question", gone, "gone"],
  ["invalid request", { status: 400, body: { error: "Invalid view-field-81" } }, "rejected"],
  ["server failure", { status: 500, body: { error: "Failed for " + questionId } }, "uncertain"],
  ["disconnect", { disconnect: true }, "uncertain"],
  ["machine change after posting", receipt, "uncertain", { nextMachine: "replacement" }],
  ["wrong status", { status: 200, body: receipt.body }, "uncertain"],
  ["different question", wrongId, "uncertain"],
  ["different outcome", { status: 202, body: { questionId, outcome: "cancelled" } }, "uncertain"]
]) {
  test(
    "answer reports " +
      JSON.stringify(reason) +
      " for " +
      JSON.stringify(name) +
      " without reposting",
    async (t) => {
      const server = await liveChat(t)
      const ticket = await offered(server.client)
      server.respond(response, change)
      const result = await server.client.answer(submit(ticket))
      assert.deepEqual(result, { route: "@answer", ok: false, reason })
      if (reason === "uncertain") refused(await server.client.answer(submit(ticket)))
      onePost(server, answered)
    }
  )
}

test("a pending plan without a question keeps an external review notice until it clears", async (t) => {
  const server = await liveChat(t)
  const { client, detail, navigation, writes } = server
  delete detail.pendingQuestion
  delete detail.items.at(-1).interactions
  detail.pendingPlanApproval = true
  setSession(server, { pendingPlanApproval: true, actionRequiredKind: "planApproval" })
  const waiting = await client.open(sessionId)
  assert.equal(waiting.question, undefined)
  assert.equal(waiting.question_status, "external")
  assert.equal(waiting.ticket, undefined)
  assert.equal(waiting.queue_ticket, undefined)
  publicData(waiting)
  detail.pendingPlanApproval = false
  setSession(server, {
    pendingPlanApproval: false,
    actionRequiredKind: undefined,
    actionRequired: false,
    sidebarState: "idle"
  })
  detail.eventCursor++
  navigation.eventCursor++
  assert.equal((await client.open(sessionId)).question_status, undefined)
  assert.deepEqual(writes(), [])
})
