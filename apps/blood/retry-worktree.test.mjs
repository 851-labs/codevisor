import assert from "node:assert/strict"
import { mkdir, rename } from "node:fs/promises"
import { test } from "node:test"

import {
  later,
  messageId,
  mirrorTranscript,
  select,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"
import {
  appendAnswer,
  changeSnapshot,
  partial,
  promptRoute,
  receipt,
  retryServer,
  snapshotPaths,
  text
} from "./retry-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const changed = { route: "@retry", ok: false, reason: "changed" }
const unconfirmed = { route: "@retry", ok: false, reason: "unconfirmed" }
const confirmed = ({ ticket }) => ({ route: "@retry", ok: true, ticket })

async function connect(t, response) {
  const server = await retryServer(t, response)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

function retryRequest(page) {
  assert.equal(page.ok, true)
  assert.equal(page.route, sessionId)
  const ticket = page.retry_turn?.ticket
  assert.match(ticket, uuid)
  assert.notEqual(ticket, messageId)
  assert.deepEqual(page.retry_turn, {
    state: "available",
    ticket,
    detail: "Internal server error."
  })
  return { session: sessionId, ticket }
}

function assertPrompt({ writes, prompts }, original = { text, messageId }) {
  assert.deepEqual(writes(), [promptRoute])
  const [{ clientId, clientActionId }] = prompts
  assert.match(clientId, uuid)
  assert.match(clientActionId, uuid)
  assert.notEqual(clientActionId, messageId)
  assert.notEqual(clientActionId, clientId)
  assert.deepEqual(prompts, [{ ...original, clientId, clientActionId }])
}

function transcript(page) {
  return page.lines.map((line) => [line.position, line.user, line.text])
}

test(
  "Retry keeps the public history and adds only the new assistant answer",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { client, requests } = server
    const page = await client.open(sessionId)
    const request = retryRequest(page)
    const history = [
      [1, true, text],
      [2, false, partial]
    ]
    assert.deepEqual(transcript(page), history)
    assert.equal(page.lines[0].outgoing, messageId)
    assert.match(page.history_key, uuid)
    assert.doesNotMatch(JSON.stringify(page), /unexpected status 500|first-attempt|native-thread/)

    const start = requests.length
    assert.deepEqual(await client.retry(request), confirmed(request))
    assertPrompt(server)
    const checks = requests.slice(start, requests.indexOf(promptRoute))
    for (const path of snapshotPaths)
      assert.equal(checks.filter((read) => read === "GET " + path).length, 2, path)

    const waiting = await client.open(sessionId)
    assert.deepEqual(waiting.retry_turn, { state: "waiting" })
    assert.equal(waiting.following, true)
    assert.equal(waiting.history_key, page.history_key)
    assert.deepEqual(transcript(waiting), history)

    setSession(server, { sidebarState: "idle", hasUnreadError: false, lastTurnFailure: undefined })
    appendAnswer(server, { text: "The café is open." })
    const finished = await client.open(sessionId)
    assert.equal(finished.ok, true)
    assert.equal(finished.history_key, page.history_key)
    assert.deepEqual(transcript(finished), [...history, [3, false, "The café is open."]])
    assert.equal(finished.lines[0].outgoing, messageId)
    assert.equal(finished.retry_turn, undefined)
    assert.match(finished.ticket, uuid)
    assert.deepEqual(server.writes(), [promptRoute])
  }
)

for (const delivered of ["queued", "steered"]) {
  test(
    "Retry accepts a " + delivered + " 202 with the original attachments",
    posixOnly,
    async (t) => {
      const server = await connect(t, { status: 202, body: { ...receipt, delivered } })
      const { client, detail } = server
      const original = { text: "", messageId, attachments }
      Object.assign(detail.items[0], {
        text: "",
        attachments: attachments.map((file) => ({ ...file, extra: "internal" }))
      })
      mirrorTranscript(detail)
      const page = await client.open(sessionId)
      const request = retryRequest(page)
      assert.deepEqual(
        page.lines[0].files.map((file) => file.id),
        attachments.map((file) => file.fileId)
      )
      assert.deepEqual(await client.retry(request), confirmed(request))
      assertPrompt(server, original)
      assert.deepEqual((await client.open(sessionId)).retry_turn, { state: "waiting" })
    }
  )
}

test("double clicks and later reuse consume one Retry ticket once", posixOnly, async (t) => {
  const server = await connect(t)
  const { client } = server
  const request = retryRequest(await client.open(sessionId))
  const replies = await Promise.all([client.retry({ ...request }), client.retry({ ...request })])
  assert.deepEqual(replies, [confirmed(request), changed])
  assert.deepEqual(await client.retry(request), changed)
  assertPrompt(server)
})

test("a newer failed attempt replaces the stale ticket for the same user", posixOnly, async (t) => {
  const server = await connect(t)
  const { client } = server
  const stale = retryRequest(await client.open(sessionId))
  appendAnswer(server, {
    text: "",
    stopKind: "harnessFailed",
    stopDetail: "unexpected status 500 Internal Server Error"
  })
  const current = retryRequest(await client.open(sessionId))
  assert.notEqual(current.ticket, stale.ticket)
  assert.deepEqual(await client.retry(stale), changed)
  assert.deepEqual(server.writes(), [])
  assert.deepEqual(await client.retry(current), confirmed(current))
  assertPrompt(server)
})

test("a read-only client sees the conversation without Retry", posixOnly, async (t) => {
  const server = await connect(t)
  retryRequest(await server.client.open(sessionId))
  const reader = await managedClient(server.home, "read-only")
  t.after(() => reader.close())
  const page = await reader.open(sessionId)
  assert.equal(page.ok, true)
  assert.deepEqual(transcript(page), [
    [1, true, text],
    [2, false, partial]
  ])
  assert.equal(page.retry_turn, undefined)
  assert.equal(reader.retry, undefined)
  assert.deepEqual(server.writes(), [])
})

test("Retry rejects a replacement checkout at the same path", posixOnly, async (t) => {
  const server = await connect(t)
  const { checkout, client } = server
  const request = retryRequest(await client.open(sessionId))
  await rename(checkout, checkout + "-old")
  await mkdir(checkout)
  assert.deepEqual(await client.retry(request), changed)
  assert.deepEqual(server.writes(), [])
})

function addSteer({ queue }) {
  queue.push({
    id: "pending",
    sessionId,
    text: "Do this next.",
    createdAt: later,
    updatedAt: later,
    steered: true
  })
}

for (const check of [1, 2]) {
  for (const [change, update] of [
    ["a nonempty queue", addSteer],
    ["a different agent", (snapshot) => setSession(snapshot, { agentSessionId: "other-thread" })],
    ["a changed model", (snapshot) => select(snapshot, "model", "gpt-5.3-codex")],
    ["a replaced checkout", ({ navigation }) => (navigation.checkouts[0].createdAt = later)],
    ["a hidden user", ({ detail }) => (detail.items[0].visibility = "private")],
    ["a mismatched assistant", ({ detail }) => (detail.conversation[1].text = "Other answer")]
  ]) {
    test("Retry blocks " + change + " at recheck " + check, posixOnly, async (t) => {
      const server = await connect(t)
      const request = retryRequest(await server.client.open(sessionId))
      changeSnapshot(server, check, update)
      assert.deepEqual(await server.client.retry(request), changed)
      assert.deepEqual(server.writes(), [])
    })
  }
}

for (const [reason, response] of [
  ["HTTP 200", { status: 200, body: receipt }],
  ["HTTP 201", { status: 201, body: receipt }],
  ["a negative receipt", { status: 202, body: { ...receipt, accepted: false } }],
  ["another session", { status: 202, body: { ...receipt, sessionId: messageId } }],
  ["another queue item", { status: 202, body: { ...receipt, queueItemId: sessionId } }],
  ["an unknown delivery", { status: 202, body: { ...receipt, delivered: "pending" } }]
]) {
  test("Retry cannot confirm " + JSON.stringify(reason), posixOnly, async (t) => {
    const server = await connect(t, response)
    const request = retryRequest(await server.client.open(sessionId))
    assert.deepEqual(await server.client.retry(request), unconfirmed)
    assert.deepEqual(await server.client.retry(request), changed)
    assertPrompt(server)
  })
}

async function uncertain(server) {
  const { client } = server
  const request = retryRequest(await client.open(sessionId))
  assert.deepEqual(await client.retry(request), unconfirmed)
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.equal(page.retry_turn?.state, "uncertain")
  const { ticket } = page.retry_turn
  assert.deepEqual(page.retry_turn, { state: "uncertain", ticket })
  assert.match(ticket, uuid)
  assert.notEqual(ticket, request.ticket)
  assert.deepEqual(await client.retry(request), changed)
  assertPrompt(server)
  return { session: sessionId, ticket }
}

for (const [reason, response] of [
  ["a lost receipt", { disconnect: true }],
  ["a partial 202", { status: 202, body: { accepted: true, sessionId, queueItemId: messageId } }]
]) {
  test(
    "only an explicit Retry replays the identical prompt after " + JSON.stringify(reason),
    posixOnly,
    async (t) => {
      const server = await connect(t, response)
      const { client, prompts, writes } = server
      const request = await uncertain(server)
      const [original] = prompts
      const refreshed = await client.open(sessionId)
      assert.deepEqual(writes(), [promptRoute])
      assert.deepEqual(await client.retry(request), confirmed(request))
      assert.deepEqual(await client.retry(request), changed)
      assert.deepEqual((await client.open(sessionId)).retry_turn, { state: "waiting" })
      assert.deepEqual(writes(), [promptRoute, promptRoute])
      assert.deepEqual(prompts, [original, original])
      assert.deepEqual(refreshed.retry_turn, { state: "uncertain", ticket: request.ticket })
    }
  )
}

test("a lost receipt cannot be replayed against a different account", posixOnly, async (t) => {
  const server = await connect(t, { disconnect: true })
  const request = await uncertain(server)
  setSession(server, { harnessAccountId: "other-account" })
  assert.deepEqual(await server.client.retry(request), changed)
  assert.equal((await server.client.open(sessionId)).retry_turn, undefined)
  assertPrompt(server)
})

test(
  "Retry after Codex commentary preserves settled tools and an earlier checklist",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { client, detail } = server
    const app = {
      viewId: "chart",
      machineId: "local",
      serverId: "reports",
      serverName: "Weather",
      toolName: "Chart",
      resourceUri: "ui://private/forecast"
    }
    const first = detail.items[1]
    Object.assign(first, {
      phase: "commentary",
      messageId: "codex-comment",
      hasDetails: true,
      apps: [app]
    })
    detail.sessionPlan = {
      entries: [{ status: "completed", content: "Check forecast", priority: "high" }]
    }
    mirrorTranscript(detail)
    const page = await client.open(sessionId)
    const request = retryRequest(page)
    assert.equal(page.lines[1].text, partial)
    assert.deepEqual(page.lines[1].apps, [{ title: "Weather", tool: "Chart" }])
    assert.doesNotMatch(JSON.stringify(page), /private\/forecast/)
    assert.deepEqual(await client.retry(request), confirmed(request))
    assertPrompt(server)
  }
)

test(
  "Retry rejects stale commentary when the mirror or public app identity is no longer usable",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const { client, detail } = server
    const last = detail.items[1]
    Object.assign(last, { phase: "commentary", messageId: "codex-comment", hasDetails: true })
    mirrorTranscript(detail)
    const request = retryRequest(await client.open(sessionId))
    detail.conversation.at(-1).phase = "final"
    assert.deepEqual(await client.retry(request), changed)
    assert.equal((await client.open(sessionId)).retry_turn, undefined)
    mirrorTranscript(detail)
    last.apps = [
      {
        viewId: "id",
        machineId: "local",
        serverId: "reports",
        serverName: "Weather",
        toolName: "Chart",
        resourceUri: "ui://private/forecast",
        private: true
      }
    ]
    assert.equal((await client.open(sessionId)).retry_turn, undefined)
    delete last.apps
    detail.sessionPlan = {
      entries: [{ status: "completed", content: "Check forecast", priority: "high", hidden: true }]
    }
    assert.equal((await client.open(sessionId)).retry_turn, undefined)
    assert.deepEqual(server.writes(), [])
  }
)

for (const [stopReason, stopDetail, stopKind] of [
  ["end_turn", "Response hit the output-token limit."],
  ["max_turn_requests", "Reached the maximum number of turns."],
  [
    "end_turn",
    "Your organization has disabled Claude subscription access for Claude Code",
    "forbidden"
  ]
]) {
  test(
    "Retry an explicit provider failure after the harness has stopped with " +
      (stopKind ?? stopReason),
    posixOnly,
    async (t) => {
      const server = await connect(t)
      const { client, detail } = server
      const last = detail.items.at(-1)
      Object.assign(last, { stopKind, stopReason, stopDetail })
      mirrorTranscript(detail)
      const page = await client.open(sessionId)
      const { ticket, state, detail: explanation } = page.retry_turn
      assert.equal(state, "available")
      assert.match(ticket, uuid)
      if (stopKind === "forbidden") {
        assert.match(explanation, /refused/)
        assert.doesNotMatch(JSON.stringify(page), /Your organization/)
      } else assert.equal(explanation, stopDetail)
      assert.deepEqual(await client.retry({ ticket, session: sessionId }), confirmed({ ticket }))
      assertPrompt(server)
    }
  )
}

function addQuestion({ detail }) {
  const last = detail.items[1]
  const question = {
    id: "q:7",
    kind: "question",
    payload: {
      questions: [
        { id: "view", question: "Which one?", options: [{ label: "List" }, { label: "Grid" }] }
      ]
    },
    answer: { outcome: "answered", answers: { view: { answers: ["List"] } } }
  }
  const first = {
    ...last,
    id: "b7aacbcd-d2bc-4a66-b0b1-bbb774d7feb3",
    text: "",
    hasDetails: true,
    interactions: [question]
  }
  for (const key of ["turnId", "stopReason", "stopKind", "stopDetail", "phase"]) delete first[key]
  detail.items.splice(1, 0, first)
  Object.assign(last, { sequence: 3, createdAt: later, startedAt: later })
  detail.nextAfter = "after:3"
  mirrorTranscript(detail)
  return question
}

test(
  "Retry after answering an agent question replays only the original prompt",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    addQuestion(server)
    const { client } = server
    const request = retryRequest(await client.open(sessionId))
    assert.deepEqual(await client.retry(request), confirmed(request))
    assertPrompt(server)
  }
)

test(
  "Retry detects drift in a resolved question and never proceeds with an unresolved question",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const question = addQuestion(server)
    const { client } = server
    const request = retryRequest(await client.open(sessionId))
    question.answer.answers.view.answers[0] = "Grid"
    assert.deepEqual(await client.retry(request), changed)
    delete question.answer
    assert.equal((await client.open(sessionId)).retry_turn, undefined)
    assert.deepEqual(server.writes(), [])
  }
)
