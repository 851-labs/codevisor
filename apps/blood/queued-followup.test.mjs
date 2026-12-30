import assert from "node:assert/strict"
import { test } from "node:test"

import {
  chat,
  later,
  messageId as otherMessageId,
  mirrorTranscript,
  select,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { discoverSteering as discover, startTurn } from "./queue-fixture.mjs"
import { submission } from "./reader.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const sessionPath = "/v1/sessions/" + sessionId
const promptRoute = "POST " + sessionPath + "/prompt"
const text = "Include the test results in your summary."
const posixOnly = { skip: process.platform === "win32" }

for (const mode of ["queue", "steer"]) {
  test(mode + " preserves a full multibyte prompt across a lost receipt", posixOnly, async () => {
    const state = chat(process.cwd())
    startTurn(state)
    const { expected, navigation, detail } = state
    const queue = []
    const posts = []
    const delivery = new Delivery({
      supportsSteering: () => true,
      check: () => ({ navigation, page: detail, queue }),
      post(id, body) {
        posts.push(body)
        const row = {
          id: body.messageId,
          sessionId: id,
          text: body.text,
          createdAt: later,
          updatedAt: later
        }
        if (mode === "steer") row.steered = true
        else detail.promptQueue.push(row)
        queue.push(row)
        throw new Error("Lost receipt")
      }
    })
    const { queue_ticket: ticket } = delivery.offers(expected, navigation, detail, queue)
    const full = "🌱".repeat(6000)
    const request = { session: sessionId, ticket, text: full, delivery: mode, retry: false }
    assert.equal(await delivery.submit({ ...request, text: full + "!" }), "blocked")
    assert.equal(await delivery.submit(request), "unknown")
    const outcome = mode === "steer" ? "steered" : "queued"
    assert.equal(await delivery.submit({ ...request, retry: true }), outcome)
    assert.equal(posts.length, 1)
    assert.equal(posts[0].text, full)
    assert.equal(posts[0].delivery, mode)
  })
}

test("a follow-up queues once as the answer grows through the final check", async (t) => {
  const server = await liveChat(t)
  const { client, detail, request } = server
  server.respond(queuedReceipt)
  assert.deepEqual(server.writes(), [])

  growAnswer(detail, "I found two")
  server.navigation.eventCursor++
  atHandoff(server, (latest) => growAnswer(latest, "I found two changes."))

  assert.equal(await client.submit(request), "queued")
  assert.equal(await client.submit({ ...request, retry: true }), "queued")
  onePrompt(server)
})

test("a queue request that the server sends immediately is accepted", async (t) => {
  const server = await liveChat(t)
  assert.equal(await server.client.submit(server.request), "accepted")
  onePrompt(server)
})

test("retrying a lost receipt without an echo reuses both IDs and the original text", async (t) => {
  const server = await loseReceipt(t)
  const { client, request, prompts } = server
  const [original] = prompts
  const retry = { ...request, retry: true }
  server.respond(queuedReceipt)

  const pending = await client.open(sessionId)
  assert.equal(pending.confirmed, undefined)
  assert.equal(await client.submit(request), "unknown")
  assert.equal(await client.submit({ ...retry, text: "Different follow-up" }), "blocked")
  onePrompt(server)

  assert.equal(await client.submit(retry), "queued")
  assert.deepEqual(prompts, [original, original])
  assert.deepEqual(server.writes(), [promptRoute, promptRoute])
})

test("a queued row with the posted ID recovers a lost receipt without another POST", async (t) => {
  const server = await loseReceipt(t)
  const { client, request, prompts } = server
  publishQueue(server, prompts[0].messageId)

  assert.equal(await client.submit({ ...request, retry: true }), "queued")
  onePrompt(server)
})

test("identical queued text under another ID cannot confirm a lost follow-up", async (t) => {
  const server = await loseReceipt(t)
  const { client, request } = server
  publishQueue(server, otherMessageId)

  assert.equal((await client.open(sessionId)).confirmed, undefined)
  assert.equal(await client.submit({ ...request, retry: true }), "unknown")
  onePrompt(server)
})

for (const [target, replace] of [
  ["agent session", (server) => setSession(server, { agentSessionId: "another-thread" })],
  ["harness account", (server) => setSession(server, { harnessAccountId: "another-account" })],
  ["model", (server) => select(server, "model", "gpt-5.3-codex")]
]) {
  test("a changed " + target + " blocks the original queue ticket", async (t) => {
    const server = await liveChat(t)
    replace(server)
    server.navigation.eventCursor++
    server.detail.eventCursor++

    assert.equal(await server.client.submit(server.request), "blocked")
    assert.deepEqual(server.writes(), [])
  })
}

test("an agent change at the final check prevents the queue POST", async (t) => {
  const server = await liveChat(t)
  atHandoff(server, (latest) => {
    latest.session.agentSessionId = "replacement-thread"
    latest.eventCursor++
  })

  assert.equal(await server.client.submit(server.request), "blocked")
  assert.deepEqual(server.writes(), [])
})

test("a lost follow-up cannot be retried against a replacement agent", async (t) => {
  const server = await loseReceipt(t)
  setSession(server, { agentSessionId: "replacement-thread" })
  server.navigation.eventCursor++
  server.detail.eventCursor++

  assert.equal(await server.client.submit({ ...server.request, retry: true }), "unknown")
  onePrompt(server)
})

test("a read-only worktree exposes no queue action", async (t) => {
  const server = await busyServer(t)
  const reader = await connect(t, worktree(server.root))
  await checkReadOnly(reader, server)
})

test("only the interactive managed client can queue a follow-up", posixOnly, async (t) => {
  const server = await busyServer(t, managedServer)
  const reader = await connect(t, managedClient(server.home, "read-only"))
  await checkReadOnly(reader, server)

  const client = await connect(t, managedClient(server.home, "interactive"))
  const request = await followup(client)
  server.respond(queuedReceipt)
  assert.equal(await client.submit(request), "queued")
  onePrompt({ ...server, request })
})

async function checkReadOnly(reader, server) {
  const page = await reader.open(sessionId)
  assert.equal(page.ok, true)
  assert.equal(page.route, sessionId)
  assert.equal(page.lines[0].text, "Review the changes.")
  assert.equal(page.ticket, undefined)
  assert.equal(page.queue_ticket, undefined)
  assert.equal(reader.submit, undefined)
  assert.deepEqual(server.writes(), [])
}

async function followup(client) {
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.equal(page.route, sessionId)
  assert.equal(page.following, true)
  assert.equal(page.lines.at(-1).streaming, true)
  assert.equal(page.ticket, undefined)
  assert.match(page.queue_ticket, /^\S+$/)
  return { session: sessionId, ticket: page.queue_ticket, text, retry: false, delivery: "queue" }
}

function onePrompt({ writes, prompts, request }) {
  assert.deepEqual(writes(), [promptRoute])
  const [{ clientActionId }] = prompts
  assert.ok(clientActionId)
  assert.notEqual(clientActionId, request.ticket)
  assert.deepEqual(prompts, [
    { text, delivery: "queue", messageId: request.ticket, clientActionId }
  ])
}

async function loseReceipt(t) {
  const server = await liveChat(t)
  server.respond(() => ({ disconnect: true }))
  assert.equal(await server.client.submit(server.request), "unknown")
  onePrompt(server)
  return server
}

function queuedReceipt({ messageId }) {
  return {
    status: 202,
    body: { accepted: true, sessionId, queueItemId: messageId, delivered: "queued" }
  }
}

function publishQueue({ detail, pages, navigation, prompts }, id) {
  const row = { id, sessionId, text: prompts[0].text, createdAt: later, updatedAt: later }
  growAnswer(detail, "I found two changes.")
  detail.promptQueue = [row]
  pages.set(sessionPath + "/queue", [structuredClone(row)])
  detail.eventCursor++
  navigation.eventCursor++
}

function growAnswer(detail, answerText) {
  const answer = detail.items.at(-1)
  answer.text = answerText
  answer.revision++
  detail.eventCursor++
  mirrorTranscript(detail)
}

function atHandoff({ pages, detail }, change) {
  const latest = structuredClone(detail)
  change(latest)
  pages.set(sessionPath, {
    toJSON() {
      pages.set(sessionPath, latest)
      return detail
    }
  })
}

async function connect(t, opening) {
  const client = await opening
  t.after(() => client.close())
  return client
}

async function liveChat(t) {
  const server = await busyServer(t)
  const client = await connect(t, worktree(server.root, { live: true }))
  return { ...server, client, request: await followup(client) }
}

async function busyServer(t, start = localServer) {
  const routes = {}
  const server = await start(t, { routes })
  const { detail, pages, requests, prompts } = server
  const navigation = pages.get("/v1/navigation")
  startTurn({ navigation, detail })

  function respond(reply) {
    routes[promptRoute] = (body) => {
      prompts.push(body)
      return reply(body)
    }
  }
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  return { ...server, navigation, respond, writes }
}

test("only an advertised send mode can use a running turn and modes cannot leak to idle chats", async (t) => {
  const server = await liveChat(t)
  const { client, request } = server
  for (const delivery of [undefined, "", "steer", "unknown", null, true]) {
    assert.equal(await client.submit({ ...request, delivery }), "blocked")
  }
  const idle = await localServer(t)
  const second = await connect(t, worktree(idle.root, { live: true }))
  const { ticket } = await second.open(sessionId)
  assert.ok(ticket)
  assert.equal(await second.submit({ ...request, ticket }), "blocked")
  assert.deepEqual(server.writes(), [])
  assert.deepEqual(idle.prompts, [])
})

test("polling replaces a ticket only when the active turn changes", async (t) => {
  const server = await liveChat(t)
  const { client, request, detail } = server
  growAnswer(detail, "More text")
  assert.equal((await client.open(sessionId)).queue_ticket, request.ticket)
  detail.items.at(-1).turnId = "replacement"
  growAnswer(detail, "New answer")
  const next = await client.open(sessionId)
  assert.ok(next.queue_ticket)
  assert.notEqual(next.queue_ticket, request.ticket)
  assert.equal(await client.submit(request), "blocked")
  assert.deepEqual(server.writes(), [])
})

for (const delivery of ["queue", "steer", "declined"]) {
  test(
    "the managed reader reports " + delivery + " from actual capability data and the receipt",
    posixOnly,
    async (t) => {
      const server = await busyServer(t, managedServer)
      const client = await connect(t, managedClient(server.home, "interactive"))
      const first = await followup(client)
      assert.equal(
        server.requests.some((r) => r.includes("capabilities")),
        false
      )
      assert.equal((await discover(server, client, "other")).can_steer, false)
      const next = await discover(server, client)
      assert.equal(next.can_steer, true)
      assert.notEqual(next.queue_ticket, first.ticket)
      assert.equal(await client.submit(first), "blocked")
      const request = {
        ...first,
        ticket: next.queue_ticket,
        delivery: delivery === "queue" ? "queue" : "steer"
      }
      const delivered = delivery === "steer" ? "steered" : "queued"
      server.respond((body) => {
        const receipt = queuedReceipt(body)
        receipt.body.delivered = delivered
        if (delivery === "declined") receipt.body.steerDeclined = true
        return receipt
      })
      const reply = await submission("@send:" + JSON.stringify(request), client.submit)
      assert.deepEqual(reply, {
        route: "@send",
        ok: true,
        ticket: request.ticket,
        delivery: "accepted",
        delivered
      })
      assert.equal(
        await client.submit({
          ...request,
          delivery: request.delivery === "queue" ? "steer" : "queue",
          retry: true
        }),
        "blocked"
      )
      assert.equal(server.prompts.length, 1)
      assert.equal(server.prompts[0].delivery, request.delivery)
    }
  )
}

for (const kind of ["planApproval", "approval", "question"]) {
  test(
    "a pending " + kind + " at the final snapshot stops a follow-up before the prompt route",
    async (t) => {
      const server = await liveChat(t)
      atHandoff(server, (latest) => {
        Object.assign(latest.session, {
          sidebarState: "waitingForUser",
          actionRequired: true,
          actionRequiredKind: kind
        })
        if (kind === "planApproval") latest.pendingPlanApproval = true
        else latest.pendingQuestion = { id: "new-request" }
        latest.eventCursor++
      })
      assert.equal(await server.client.submit(server.request), "blocked")
      assert.deepEqual(server.writes(), [])
    }
  )
}

test(
  "a lost steering receipt recovers the actual pending steer by ID without another POST",
  posixOnly,
  async (t) => {
    const server = await busyServer(t, managedServer)
    const client = await connect(t, managedClient(server.home, "interactive"))
    const { queue_ticket: ticket } = await discover(server, client)
    const request = { ticket, text, session: sessionId, delivery: "steer", retry: false }
    server.respond(() => ({ disconnect: true }))
    assert.equal(await client.submit(request), "unknown")
    server.pages.set(sessionPath + "/queue", [
      { sessionId, id: ticket, text, steered: true, createdAt: later, updatedAt: later }
    ])
    assert.equal(await client.submit({ ...request, retry: true }), "steered")
    assert.equal(server.prompts.length, 1)
  }
)

test("a queued follow-up removed by another client releases the chat only after a settled turn and empty queue", async (t) => {
  const server = await liveChat(t)
  const { client, detail, pages, request } = server
  server.respond(queuedReceipt)
  assert.equal(await client.submit(request), "queued")
  publishQueue(server, request.ticket)
  assert.equal((await client.open(sessionId)).withdrawn, undefined)
  detail.promptQueue = []
  growAnswer(detail, "Still working")
  assert.equal((await client.open(sessionId)).withdrawn, undefined)
  setSession(server, { sidebarState: "idle", workingStartedAt: undefined })
  Object.assign(detail.items.at(-1), {
    isGenerating: false,
    stopReason: "end_turn",
    endedAt: later
  })
  growAnswer(detail, "Complete.")
  assert.equal((await client.open(sessionId)).withdrawn, undefined)
  pages.set(sessionPath + "/queue", [])
  detail.eventCursor++
  const settled = await client.open(sessionId)
  assert.equal(settled.withdrawn, request.ticket)
  assert.equal(settled.confirmed, undefined)
  assert.ok(settled.ticket && settled.ticket !== request.ticket)
  assert.equal(await client.submit({ ...request, retry: true }), "blocked")
  onePrompt(server)
})

test(
  "an observed steer can be recovered after withdrawal and a fully drained turn",
  posixOnly,
  async (t) => {
    const server = await busyServer(t, managedServer)
    const { detail, pages } = server
    const client = await connect(t, managedClient(server.home, "interactive"))
    const { queue_ticket: ticket } = await discover(server, client)
    const item = { sessionId, id: ticket, text, steered: true, createdAt: later, updatedAt: later }
    server.respond(() => ({ disconnect: true }))
    const request = { ticket, text, session: sessionId, delivery: "steer", retry: false }
    assert.equal(await client.submit(request), "unknown")
    pages.set(sessionPath + "/queue", [item])
    const waiting = await client.open(sessionId)
    assert.deepEqual(waiting.receipts, [{ ticket, result: "steered" }])
    pages.set(sessionPath + "/queue", [])
    growAnswer(detail, "Still checking")
    assert.equal((await client.open(sessionId)).withdrawn, undefined)
    setSession(server, { sidebarState: "idle", workingStartedAt: undefined })
    Object.assign(detail.items.at(-1), {
      isGenerating: false,
      stopReason: "end_turn",
      endedAt: later
    })
    growAnswer(detail, "Complete.")
    const settled = await client.open(sessionId)
    assert.deepEqual(settled.receipts, [{ ticket, result: "withdrawn" }])
    assert.ok(settled.ticket && settled.ticket !== ticket)
    assert.equal(await client.submit({ ...request, retry: true }), "blocked")
    assert.equal(server.prompts.length, 1)
  }
)
