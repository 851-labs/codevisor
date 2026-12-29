import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import {
  createdAt,
  later,
  messageId as otherMessageId,
  mirrorTranscript,
  option,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const promptRoute = "POST /v1/sessions/" + sessionId + "/prompt"
const text = "Summarize the changes in this worktree."
const selections = { model: "gpt-5.4", effort: "high", speed: "standard" }
const posixOnly = { skip: process.platform === "win32" }

test("a reopened deferred chat accepts a first prompt and a retry with one POST", async (t) => {
  const server = await liveChat(t)
  const { client, prompts, writes } = server
  const request = await firstPrompt(client)
  const inspections = () =>
    server.requests.filter((path) => path.startsWith("GET /v1/capabilities?"))
  assert.deepEqual(inspections(), [])
  assert.deepEqual(writes(), [])

  advance(server)
  assert.equal(await client.submit(request), "accepted")
  assert.equal(await client.submit({ ...request, retry: true }), "accepted")
  assert.deepEqual(writes(), [promptRoute])
  const query = new URLSearchParams({ cwd: server.detail.session.cwd, harnessId: "codex" })
  for (const [field, value] of Object.entries(selections)) query.set("config." + field, value)
  assert.deepEqual(inspections(), ["GET /v1/capabilities?" + query.toString()])
  const [{ clientActionId }] = prompts
  assert.ok(clientActionId)
  assert.notEqual(clientActionId, request.ticket)
  assert.deepEqual(prompts, [
    { text, delivery: "queue", messageId: request.ticket, clientActionId }
  ])

  const awaitingEcho = await client.open(sessionId)
  assert.equal(awaitingEcho.ticket, undefined)
  assert.equal(awaitingEcho.confirmed, undefined)
})

test("a Claude chat can start from a saved model with the extended context suffix", async (t) => {
  const server = await deferredServer(t)
  setSession(server, {
    harnessId: "claude-code",
    configSelections: { model: "opus[1m]", effort: "max" }
  })
  const [scope] = server.pages.get("/v1/capabilities").harnesses
  scope.harness.id = "claude-code"
  scope.configOptions = [
    option("model", "model", "opus[1m]", "sonnet"),
    option("effort", "thought_level", "max", "high")
  ]
  const client = await connect(t, worktree(server.root, { live: true }))
  const page = await client.open(sessionId)
  assert.equal(page.harness, "claude-code")
  assert.equal(page.model, "opus[1m]")
  assert.equal(page.effort, "Max")
  assert.ok(page.ticket)
  assert.equal(
    await client.submit({ session: sessionId, ticket: page.ticket, text, retry: false }),
    "accepted"
  )
  assert.deepEqual(server.writes(), [promptRoute])
})

test("a missing agent ID in both snapshots cannot authorize an empty chat", async (t) => {
  const server = await deferredServer(t)
  delete server.navigation.sessions[0].agentSessionId
  delete server.detail.session.agentSessionId
  const client = await connect(t, worktree(server.root, { live: true }))
  const page = await client.open(sessionId)
  assert.equal(page.route, sessionId)
  assert.deepEqual(page.lines, [])
  assert.equal(page.ticket, undefined)

  setSession(server, { agentSessionId: "" })
  advance(server)
  await firstPrompt(client)
  assert.deepEqual(server.writes(), [])
})

for (const [change, replace] of [
  ["the owning pane", (server) => (server.navigation.panes[0].createdAt = later)],
  ["the harness account", (server) => setSession(server, { harnessAccountId: "second-account" })],
  ["the agent ID", (server) => setSession(server, { agentSessionId: "another-thread" })],
  ["the saved model", (server) => changeSelection(server, { model: "gpt-5.3-codex" })],
  ["the reasoning effort", (server) => changeSelection(server, { effort: "medium" })],
  ["the speed", (server) => changeSelection(server, { speed: "fast" })]
]) {
  test("the first prompt is blocked when " + change + " changes before send", async (t) => {
    const server = await liveChat(t)
    const request = await firstPrompt(server.client)
    replace(server)
    advance(server)

    assert.equal(await server.client.submit(request), "blocked")
    assert.deepEqual(server.writes(), [])
  })
}

for (const [failure, change] of [
  [
    "account changed",
    (row) => {
      row.harness.auth.activeAccountId = "new-account"
    }
  ],
  [
    "account no longer active",
    (row) => {
      delete row.harness.auth
    }
  ],
  [
    "model no longer available",
    (row) => {
      row.configOptions[0].options.shift()
    }
  ],
  [
    "reasoning fell back",
    (row) => {
      row.configOptions[1].currentValue = "medium"
    }
  ],
  [
    "speed missing",
    (row) => {
      row.configOptions.pop()
    }
  ],
  [
    "settings ignored",
    (row) => {
      row.unappliedConfigSelections = { effort: "high" }
    }
  ],
  [
    "timed out",
    (row) => {
      row.inspectionFailed = true
    }
  ]
]) {
  test("a reopened first send stops when the provider reports " + failure, async (t) => {
    const server = await liveChat(t)
    const request = await firstPrompt(server.client)
    change(server.pages.get("/v1/capabilities").harnesses[0])
    assert.equal(await server.client.submit(request), "blocked")
    assert.deepEqual(server.writes(), [])
  })
}

test("a matching echo recovers a lost receipt after agent assignment", async (t) => {
  const { server, request, posted } = await loseReceipt(t)
  const { client, writes } = server
  const pending = await client.open(sessionId)
  assert.equal(pending.confirmed, undefined)
  assert.equal(pending.ticket, undefined)

  completeTurn(server, posted)
  assert.equal(await client.submit({ ...request, retry: true }), "accepted")
  const reply = await client.open(sessionId)
  assert.equal(reply.confirmed, request.ticket)
  assert.equal(reply.lines[0].outgoing, request.ticket)
  assert.equal(reply.lines[0].text, text)
  assert.ok(reply.ticket)
  assert.notEqual(reply.ticket, request.ticket)
  assert.deepEqual(writes(), [promptRoute])
})

test("the same text under another message ID cannot confirm a lost first prompt", async (t) => {
  const { server, request, posted } = await loseReceipt(t)
  completeTurn(server, { ...posted, messageId: otherMessageId })

  assert.equal(await server.client.submit({ ...request, retry: true }), "unknown")
  const reply = await server.client.open(sessionId)
  assert.equal(reply.lines[0].outgoing, otherMessageId)
  assert.equal(reply.confirmed, undefined)
  assert.equal(reply.ticket, undefined)
  assert.deepEqual(server.writes(), [promptRoute])
})

test("only interactive mode offers a deferred prompt on a managed server", posixOnly, async (t) => {
  const { home, writes } = await deferredServer(t, managedServer)
  const reader = await connect(t, managedClient(home, "read-only"))
  assert.equal((await reader.open(sessionId)).ticket, undefined)
  const client = await connect(t, managedClient(home, "interactive"))
  const request = await firstPrompt(client)
  assert.equal(await client.submit(request), "accepted")
  assert.deepEqual(writes(), [promptRoute])
})

async function firstPrompt(client) {
  assert.equal(client.snapshot.workspaces[0].home.id, sessionId)
  const page = await client.open(sessionId)
  assert.equal(page.route, sessionId)
  assert.deepEqual(page.lines, [])
  assert.equal(page.model, selections.model)
  assert.ok(page.ticket)
  assert.notEqual(page.ticket, client.snapshot.launch)
  return { session: sessionId, ticket: page.ticket, text, retry: false }
}

async function connect(t, connection) {
  const client = await connection
  t.after(() => client.close())
  return client
}

async function liveChat(t) {
  const server = await deferredServer(t)
  await prepareWorktree(server)
  const client = await connect(t, worktree(server.root, { live: true }))
  return { ...server, client }
}

async function deferredServer(t, start = localServer) {
  const routes = {}
  const server = await start(t, { routes })
  const { detail, pages, requests } = server
  const navigation = pages.get("/v1/navigation")
  const { items, stateUpdates } = detail
  pages.set("/v1/capabilities", {
    harnesses: [
      {
        harness: {
          id: "codex",
          enabled: true,
          readiness: { state: "ready" },
          auth: { activeAccountId: detail.session.harnessAccountId }
        },
        configOptions: structuredClone(stateUpdates[0].configOptions)
      }
    ]
  })
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  const fixture = { ...server, navigation, routes, writes, turn: { items, stateUpdates } }
  Object.assign(navigation.panes[0], { title: "New Chat", resourceServerId: "local" })
  setSession(fixture, {
    title: "New Chat",
    createdBy: "user",
    agentSessionId: "",
    configSelections: { ...selections },
    sidebarStateChangedAt: createdAt,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    usage: {}
  })
  Object.assign(detail, {
    items: [],
    conversation: [],
    stateUpdates: [],
    eventCursor: navigation.eventCursor,
    usage: {}
  })
  return fixture
}

async function prepareWorktree(server) {
  const { navigation, root } = server
  const [project] = navigation.projects
  const worktreeId = "7f55aab4-09f0-4023-ba2f-b453530ed3b1"
  const name = "violet"
  const path = join(root, "worktrees.noindex", project.id, name)
  await mkdir(path, { recursive: true })
  project.locations[0].isGitRepository = true
  Object.assign(navigation.checkouts[0], { path, worktreeId, worktreeName: name })
  Object.assign(navigation.workspaces[0], { rootDirectory: path, handle: name })
  setSession(server, { cwd: path, worktreeName: name })
  server.detail.setupActivities.push({
    id: "worktree.setup:" + worktreeId,
    kind: "worktree.setup",
    subjectId: worktreeId,
    worktreeId,
    projectId: project.id,
    name,
    branch: "codevisor/" + name,
    createdAt,
    state: "completed"
  })
}

function advance({ navigation, detail }) {
  navigation.eventCursor++
  detail.eventCursor++
}

function changeSelection(server, change) {
  setSession(server, { configSelections: { ...selections, ...change } })
}

async function loseReceipt(t) {
  const server = await liveChat(t)
  const request = await firstPrompt(server.client)
  let posted
  server.routes[promptRoute] = (body) => {
    posted = body
    return { disconnect: true }
  }
  assert.equal(await server.client.submit(request), "unknown")
  assert.equal(posted.messageId, request.ticket)
  assert.equal(posted.text, text)
  return { server, request, posted }
}

function completeTurn(server, { messageId, text: prompt }) {
  const { detail, turn } = server
  const { items, stateUpdates } = turn
  setSession(server, {
    agentSessionId: "47c9fa25-80a2-41c6-a1ec-1c31a40539e2",
    updatedAt: later,
    sidebarStateChangedAt: later
  })
  Object.assign(items[0], { id: "3a787d72-1068-47a7-8b99-638b773c6b00", messageId, text: prompt })
  Object.assign(items[1], {
    id: "5dd625ef-18e4-4eb5-a4d4-20a0957667a8",
    text: "The worktree contains one change.",
    stopReason: "end_turn",
    endedAt: later
  })
  Object.assign(detail, { items, stateUpdates, nextAfter: "after:" + items.at(-1).sequence })
  mirrorTranscript(detail)
  advance(server)
}
