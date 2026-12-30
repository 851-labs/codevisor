import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { botQuestionServer } from "./bot-question-fixture.mjs"
import { sessionId } from "./delivery-fixture.mjs"
import { permissionId, replaceQuestion } from "./question-server.mjs"
import { serveReader } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

const managed = { skip: process.platform === "win32" }
const route = "bot:fern"
const accepted = { route: "@answer", ok: true }
const cancelled = { outcome: "cancelled" }
const answered = {
  outcome: "answered",
  answers: {
    "view-field-81": { answers: ["Grid"] },
    "city-field-92": { answers: ["Montréal"] }
  }
}
const questionText = /Which view\?|Which city\?|Compact rows|Allow this command|bun test|Montréal/
const actionId = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

async function setup(t, options = {}) {
  const server = await botQuestionServer(t, options)
  const client = await managedClient(server.home, options.mode ?? "interactive")
  t.after(() => client.close())
  await client.open("@bots")
  const open = () => client.open(route)
  const reply = await open()
  assert.equal(reply.ok, true)
  assert.equal(reply.route, route)
  assert.deepEqual(
    reply.lines.map((line) => line.text),
    ["Hello"]
  )
  assert.deepEqual(server.writes(), [])
  return { ...server, client, open, reply }
}

function publicReply(reply) {
  const wire = JSON.stringify(reply)
  assert.ok(!wire.includes(permissionId))
  assert.doesNotMatch(wire, /call(:|%3A)View|view-field-|city-field-|provider-(turn|text)-/)
  assert.doesNotMatch(wire, /private-agent|private-account|pendingQuestion|interactions|questionId/)
  assert.doesNotMatch(wire, /I need your input|Explore the layout|textResource|autoResolutionMs/)
  const { question: _question, ...rest } = reply
  assert.doesNotMatch(JSON.stringify(rest), questionText)
}

function offered(reply) {
  publicReply(reply)
  assert.match(reply.bot_scope, /^\S+$/)
  assert.equal(reply.ticket, undefined)
  assert.ok(reply.question, "expected a question on the verified bot home")
  const { ticket } = reply.question
  assert.match(ticket, /^\S+$/)
  assert.notEqual(ticket, reply.bot_scope)
  return ticket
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

function refused(reply) {
  assert.equal(reply.route, "@answer")
  assert.equal(reply.ok, false)
  publicReply(reply)
}

function onePost(server, body, id = "call%3AView%2F7%3Fpart%3D2") {
  assert.deepEqual(server.writes(), ["POST /v1/sessions/fern-session/questions/" + id + "/answer"])
  assert.equal(server.bodies.length, 1)
  const [{ clientActionId, ...actual }] = server.bodies
  assert.match(clientActionId, actionId)
  assert.deepEqual(actual, body)
}

test("racing bot answers post choices and free text once", managed, async (t) => {
  const server = await setup(t)
  const { client, reply } = server
  const ticket = offered(reply)
  assert.deepEqual(reply.question, {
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

  const replies = await Promise.all([client.answer(submit(ticket)), client.answer(submit(ticket))])
  assert.deepEqual(
    replies.filter((result) => result.ok),
    [accepted]
  )
  refused(replies.find((result) => !result.ok))
  onePost(server, answered)
})

test("an ordinary bot question can be cancelled without submitting choices", managed, async (t) => {
  const server = await setup(t)
  const ticket = offered(server.reply)
  const input = Readable.from(["@answer:" + JSON.stringify({ ticket, ...cancelled }) + "\n"])
  const output = new PassThrough()
  t.after(() => output.destroy())
  await serveReader("{}", server.client.open, { answer: server.client.answer }, input, output)
  const lines = output.read().toString().trim().split("\n")
  assert.deepEqual(
    lines.map((line) => JSON.parse(line)),
    [{}, accepted]
  )
  onePost(server, cancelled)
})

test("a bot command requires an explicit approval decision", managed, async (t) => {
  const server = await setup(t, { approval: true })
  const { client, reply } = server
  const ticket = offered(reply)
  assert.equal(reply.question.command, true)
  assert.equal(reply.question.message, "bun test")
  const choices = reply.question.questions[0].options.map((option) => option.label)
  assert.deepEqual(choices, ["Allow", "Allow for session", "Deny"])
  refused(await client.answer({ ticket, ...cancelled }))
  assert.deepEqual(server.writes(), [])

  assert.deepEqual(await client.answer({ ticket, decision: "Allow" }), accepted)
  const body = { outcome: "answered", answers: { approval: { answers: ["Allow"] } } }
  onePost(server, body, permissionId)
})

for (const [status, response] of Object.entries({
  accepted: undefined,
  uncertain: { disconnect: true }
})) {
  test("a refresh cannot replay an " + status + " bot answer", managed, async (t) => {
    const server = await setup(t, { response })
    const { client, reply, open, page, sync } = server
    const ticket = offered(reply)
    const result = await client.answer(submit(ticket))
    if (status === "accepted") assert.deepEqual(result, accepted)
    else assert.deepEqual(result, { route: "@answer", ok: false, reason: "uncertain" })

    page.eventCursor++
    sync()
    const current = await open()
    assert.equal(current.question_status, status)
    refused(await client.answer(submit(offered(current))))
    refused(await client.answer({ ticket, ...cancelled }))

    await client.open("@bots")
    const reopened = await open()
    assert.equal(reopened.question_status, status)
    refused(await client.answer(submit(offered(reopened))))
    onePost(server, answered)
  })
}

function switchProvider({ sample, page, navigation, sync }, key) {
  sample.session[key] = "replacement"
  page.session[key] = "replacement"
  navigation.eventCursor++
  page.eventCursor++
  sync()
}

function replaceBot({ sample }) {
  sample.bot.createdAt = sample.session.updatedAt
}

function replaceTurn({ page, sync }) {
  const turn = page.items.at(-1)
  turn.turnId = "other-turn"
  turn.revision++
  page.eventCursor++
  sync()
}

async function replaceCheckout({ path }) {
  await rename(path, path + "-previous")
  await mkdir(path)
}

function changeQueue({ page, queue }) {
  const { id, updatedAt } = page.session
  queue.push({
    id: "queued-1",
    sessionId: id,
    origin: "user",
    text: "Later",
    createdAt: updatedAt,
    updatedAt
  })
}

function enqueueFollowup(server) {
  changeQueue(server)
  server.page.promptQueue = structuredClone(server.queue)
  server.page.eventCursor++
  server.sync()
}

for (const [change, mutate] of [
  ["the bot is replaced", replaceBot],
  ["the owning turn changes", replaceTurn],
  ["the agent changes", (server) => switchProvider(server, "agentSessionId")],
  ["the account changes", (server) => switchProvider(server, "harnessAccountId")],
  ["a new checkout occupies the same path", replaceCheckout],
  ["the queue no longer matches session detail", changeQueue],
  ["a follow-up appears in both queue snapshots", enqueueFollowup],
  ["the directory replaces the active home", ({ client }) => client.open("@bots")]
]) {
  test("a bot answer never posts after " + change, managed, async (t) => {
    const server = await setup(t)
    const ticket = offered(server.reply)
    await mutate(server)
    refused(await server.client.answer(submit(ticket)))
    assert.deepEqual(server.writes(), [])
  })
}

function staleTranscript({ page }) {
  page.eventCursor++
}

function otherOwner({ sample }) {
  sample.context.items.at(-1).turnId = "other-turn"
}

function otherPreview({ page }) {
  page.session.latestBotMessage.text = "Different preview"
}

function foreignRequest({ page, sync }) {
  page.pendingQuestion.serverId = "remote"
  sync()
}

for (const [source, change] of [
  ["an older transcript cursor", staleTranscript],
  ["a different transcript owner", otherOwner],
  ["a conflicting bot preview", otherPreview],
  ["a question from another server", foreignRequest]
]) {
  test("refreshing with " + source + " revokes the question", managed, async (t) => {
    const server = await setup(t)
    const ticket = offered(server.reply)
    change(server)
    const current = await server.open()
    assert.equal(current.ok, true)
    assert.equal(current.question, undefined)
    publicReply(current)
    refused(await server.client.answer({ ticket, ...cancelled }))
    assert.deepEqual(server.writes(), [])
  })
}

test("reordered bot options require a fresh ticket", managed, async (t) => {
  const server = await setup(t)
  const { page, client, open, sync } = server
  const ticket = offered(server.reply)
  const next = structuredClone(page.pendingQuestion)
  next.questions[0].options.reverse()
  replaceQuestion(page, next)
  sync()

  refused(await client.answer(submit(ticket)))
  assert.deepEqual(server.writes(), [])
  const current = offered(await open())
  assert.notEqual(current, ticket)
  assert.deepEqual(await client.answer(submit(current)), accepted)
  onePost(server, {
    outcome: "answered",
    answers: { ...answered.answers, "view-field-81": { answers: ["List"] } }
  })
})

test("external resolution retires the bot question and ticket", managed, async (t) => {
  const server = await setup(t)
  const { client, page, navigation, sample, sync, open } = server
  const ticket = offered(server.reply)
  const turn = page.items.at(-1)
  turn.interactions[0].answer = answered
  turn.revision++
  delete page.pendingQuestion
  for (const session of [sample.session, page.session]) {
    session.actionRequired = false
    delete session.actionRequiredKind
    session.sidebarState = "inProgress"
  }
  sample.conversation.working = true
  navigation.eventCursor++
  page.eventCursor++
  sync()

  refused(await client.answer(submit(ticket)))
  const current = await open()
  assert.equal(current.ok, true)
  assert.equal(current.question, undefined)
  assert.equal(current.question_status, undefined)
  publicReply(current)
  assert.deepEqual(server.writes(), [])
})

for (const [name, options] of Object.entries({
  archived: { archived: true },
  "read-only": { mode: "read-only", approval: true }
})) {
  test(name + " bot history omits actionable questions", managed, async (t) => {
    const { reply, client } = await setup(t, options)
    publicReply(reply)
    assert.equal(reply.question, undefined)
    assert.equal(reply.ticket, undefined)
    if (options.archived) assert.equal(reply.bot_scope, undefined)
    else assert.equal(client.answer, undefined)
  })
}

test(
  "opening a workspace removes a bot approval ticket even before the next roster read",
  managed,
  async (t) => {
    const { reply, client, writes } = await setup(t, { approval: true })
    const ticket = offered(reply)
    assert.equal((await client.open(sessionId)).ok, true)
    refused(await client.answer({ ticket, decision: "Allow" }))
    assert.deepEqual(writes(), [])
  }
)

for (const path of ["bots", "navigation", "sessions/fern-session/queue"]) {
  test("the last bot answer check rejects a changed " + path + " response", managed, async (t) => {
    const { client, reply, pages, routes, writes } = await setup(t)
    const ticket = offered(reply)
    const uri = "/v1/" + path
    const original = pages.get(uri)
    pages.delete(uri)
    let count = 0
    routes["GET " + uri] = () => {
      count++
      if (count === 1) return { status: 200, body: original }
      if (path === "navigation") return { status: 200, body: { ...original, panes: [] } }
      if (path === "bots") return { status: 200, body: [] }
      return { status: 200, body: [{ id: "added-after-check" }] }
    }
    refused(await client.answer(submit(ticket)))
    assert.equal(count, 2)
    assert.deepEqual(writes(), [])
  })
}
