import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { idleTarget, transcriptRevision, watchIdleChat } from "./idle-chat.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { serveReader, submission } from "./reader.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const route = "@idle:" + sessionId
const path = "sessions/" + sessionId + "/transcript?limit=1&before=0"
const waiting = { route, ok: true, waiting: true }
const page = (eventCursor) => ({ eventCursor, items: [], hasNewer: false, hasMore: false })

async function read(open, id = route) {
  const signal = AbortSignal.timeout(10000)
  for (;;) {
    const reply = await open(id)
    if (!reply.waiting) return reply
    assert.deepEqual(reply, { route: id, ok: true, waiting: true })
    await setImmediate(undefined, { signal })
  }
}

test("a probe withholds transcript metadata and coalesces repeated checks during a slow read", async () => {
  const gate = Promise.withResolvers()
  const requests = []
  const poll = watchIdleChat(new Map([[sessionId, { id: sessionId }]]), (request) => {
    requests.push(request)
    return gate.promise
  })
  assert.deepEqual(poll(route), waiting)
  assert.deepEqual(poll(route), waiting)
  assert.deepEqual(requests, [path])
  gate.resolve({ ...page(0), stateUpdates: [{ private: "not for display" }] })
  assert.deepEqual(await read(poll), { route, ok: true, through: 0 })
  assert.equal(requests.length, 1)
})

test("a replaced route never receives the predecessor's result", async () => {
  const routes = new Map([[sessionId, { id: sessionId }]])
  const gate = Promise.withResolvers()
  let count = 0
  const poll = watchIdleChat(routes, async () => (++count === 1 ? gate.promise : page(12)))
  assert.deepEqual(poll(route), waiting)
  routes.set(sessionId, { id: sessionId })
  gate.resolve(page(98))
  assert.deepEqual(await read(poll), { route, ok: true, through: 12 })
  assert.equal(count, 2)
})

test("a late check for the other pane cannot be delivered to the focused chat", async () => {
  const routes = new Map([sessionId, "other"].map((id) => [id, { id }]))
  const gate = Promise.withResolvers()
  const poll = watchIdleChat(routes, (key) => (key === path ? gate.promise : page(7)))
  assert.deepEqual(poll(route), waiting)
  assert.deepEqual(poll("@idle:other"), { ...waiting, route: "@idle:other" })
  gate.resolve(page(55))
  assert.deepEqual(await read(poll, "@idle:other"), { route: "@idle:other", ok: true, through: 7 })
})

test("chat probes reject out-of-scope routes before reading", () => {
  const routes = new Map([
    ["file", { id: "file", path: "/project/document" }],
    ["mismatch", { id: "another" }]
  ])
  const poll = watchIdleChat(routes, assert.fail)
  for (const id of ["", "..", "a/b", "a?b", "a#b", "a:b", "a".repeat(129), "@send"]) {
    assert.equal(idleTarget("@idle:" + id), undefined)
    assert.throws(() => poll("@idle:" + id), /Unknown/)
  }
  for (const id of ["unknown", "file", "mismatch"]) {
    assert.throws(() => poll("@idle:" + id), /Unknown/)
  }
})

test("only a bounded nonnegative session revision on the empty page can wake a chat", async () => {
  for (const bad of [undefined, null, -1, 1.5, "11", 2 ** 53]) {
    await assert.rejects(
      transcriptRevision(() => page(bad), sessionId),
      /Invalid/
    )
  }
  for (const data of [
    {},
    { hasNewer: true },
    { hasMore: true },
    { items: [{}] },
    { items: null }
  ]) {
    const body = Object.keys(data).length ? { ...page(1), ...data } : data
    await assert.rejects(
      transcriptRevision(() => body, sessionId),
      /Invalid/
    )
  }
})

test("the private pipe allows a chat revision query and closes on an unrecognized subroute", async () => {
  const received = []
  const requests = []
  const out = new PassThrough()
  out.on("data", (chunk) => received.push(chunk))
  const input = Readable.from([route + "\n@idle:../files\n@sidebar\n"])
  await serveReader(
    "{}",
    async (id) => {
      requests.push(id)
      return waiting
    },
    {},
    input,
    out
  )
  assert.deepEqual(requests, [route])
  assert.deepEqual(Buffer.concat(received).toString().trim().split("\n").map(JSON.parse), [
    {},
    waiting
  ])
})

test("an idle worktree chat checks its own revision without fetching navigation or message bodies", async (t) => {
  const { root, requests, pages, detail } = await localServer(t)
  const client = await worktree(root)
  t.after(() => client.close())
  const loaded = await client.open(sessionId)
  pages.set("/v1/sessions/" + sessionId + "/transcript", page(detail.eventCursor))
  const first = requests.length
  assert.deepEqual(await read(client.open), { route, ok: true, through: loaded.cursor })
  assert.deepEqual(requests.slice(first), [
    "GET /v1/health",
    "GET /v1/info",
    "GET /v1/" + path,
    "GET /v1/health",
    "GET /v1/info"
  ])
})

test("lost replies and a changed service cannot publish a revision, then valid checks resume", async (t) => {
  let attempt = 0
  const { root, pages } = await localServer(t, {
    routes: {
      ["GET /v1/" + path]: (_, { info }) => {
        if (++attempt === 1) return { disconnect: true }
        if (attempt === 2) info.machineId = "different-machine"
        return { status: 200, body: page(92) }
      }
    }
  })
  const client = await worktree(root)
  t.after(() => client.close())
  for (let i = 0; i < 2; i++) assert.deepEqual(await read(client.open), { route, ok: false })
  pages.get("/v1/info").machineId = "test"
  assert.deepEqual(await read(client.open), { route, ok: true, through: 92 })
})

for (const mode of ["read-only", "interactive"]) {
  test(
    "an external turn reaches an idle " +
      mode +
      " Mac without a sidebar event or a second submission",
    { skip: process.platform === "win32" },
    async (t) => {
      const { home, requests, pages, detail, prompts } = await managedServer(t, {
        routes: {
          ["GET /v1/" + path]: (_, state) => ({ status: 200, body: page(state.detail.eventCursor) })
        }
      })
      const observer = await managedClient(home, mode)
      t.after(() => observer.close())
      const sender = await managedClient(home, "interactive")
      t.after(() => sender.close())
      const before = await observer.open(sessionId)
      const initial = await read(observer.open)
      assert.equal(initial.through, before.cursor)
      const navigation = pages.get("/v1/navigation")
      const global = navigation.eventCursor
      const { ticket } = await sender.open(sessionId)
      const text = "How did the keyboard checks go?"
      const request = { ticket, session: sessionId, text, files: [], retry: false }
      const result = await submission("@send:" + JSON.stringify(request), sender.submit)
      assert.equal(result.delivery, "accepted")
      assert.deepEqual(
        prompts.map((prompt) => prompt.text),
        [text]
      )
      detail.items.push(
        { ...detail.items[0], id: randomUUID(), sequence: 3, text, messageId: ticket },
        { ...detail.items[1], id: randomUUID(), sequence: 4, text: "All keyboard checks passed." }
      )
      mirrorTranscript(detail)
      detail.eventCursor += 2
      assert.equal(navigation.eventCursor, global)
      const change = await read(observer.open)
      assert.deepEqual(change, { route, ok: true, through: before.cursor + 2 })
      const updated = await observer.open(sessionId)
      assert.equal(updated.cursor, change.through)
      assert.deepEqual(
        updated.lines.slice(-2).map((row) => row.text),
        [text, "All keyboard checks passed."]
      )
      assert.equal(Boolean(updated.ticket), mode === "interactive")
      assert.deepEqual(await read(observer.open), change)
      assert.deepEqual(
        requests.filter((r) => !r.startsWith("GET ")),
        ["POST /v1/sessions/" + sessionId + "/prompt"]
      )
      navigation.sessions[0].createdAt = "2025-05-04T00:00:00.000Z"
      await assert.rejects(observer.open(sessionId), /Workspace tab/)
    }
  )
}

function botSetup() {
  const prefix = "/v1/sessions/fern-session"
  const probe = "GET " + prefix + "/transcript?limit=1&before=0"
  const createdAt = "2026-11-10T12:34:56.000Z"
  const home = { serverId: "local", projectId: "fern-project", workspaceId: "fern-home", createdAt }
  const session = { ...home, id: "fern-session", sidebarState: "idle" }
  const bot = { ...home, id: "fern", sessionId: session.id, name: "Fern", isArchived: false }
  const conversation = {
    messages: [
      { id: "welcome", sessionId: session.id, sender: "bot", sequence: 1, text: "Hello", createdAt }
    ],
    hasMore: false,
    working: false
  }
  const context = { items: [], eventCursor: 4 }
  function register(pages) {
    const listing = pages.get("/v1/navigation")
    listing.projects.push({ id: home.projectId, createdAt, isBot: true })
    listing.workspaces.push({
      ...home,
      id: home.workspaceId,
      mainSessionId: session.id,
      isArchived: false
    })
    listing.sessions.push(session)
    pages.set("/v1/bots", [bot])
    pages.set("/v1/sync/bot-sections", { namespace: "bot-sections", entries: [] })
    pages.set(prefix + "/conversation", conversation)
  }
  const routes = {
    [probe]: () => ({ status: 200, body: page(context.eventCursor) }),
    ["GET " + prefix + "/transcript?limit=32"]: () => ({ status: 200, body: context })
  }
  return { session, bot, register, context, conversation, probe, routes }
}

for (const mode of ["read-only", "interactive"]) {
  test(
    "a visible " + mode + " bot wakes for a new message without rebuilding the directory",
    async (t) => {
      const { session, register, context, conversation, probe, routes } = botSetup()
      const portable = process.platform === "win32"
      const server = await (portable ? localServer : managedServer)(t, { routes })
      const { pages, requests } = server
      register(pages)
      let client
      if (portable) client = await worktree(server.root, { live: mode === "interactive" })
      else client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const key = "@idle:bot:fern"
      await assert.rejects(client.open(key), /Unknown/)
      await client.open("@bots")
      await assert.rejects(client.open(key), /Unknown/)
      const old = await client.open("bot:fern")
      assert.equal(old.cursor, 4)
      assert.ok(old.bot_scope)
      assert.deepEqual(await read(client.open, key), { route: key, ok: true, through: 4 })
      const initial = requests.length
      session.latestBotMessage = { text: "The garden is ready" }
      session.unreadCount = 1
      conversation.messages.push({
        ...conversation.messages[0],
        id: "update",
        sequence: 2,
        text: "The garden is ready"
      })
      context.eventCursor = 6
      assert.deepEqual(await read(client.open, key), { route: key, ok: true, through: 6 })
      assert.deepEqual(
        requests.slice(initial).filter((r) => r.includes("sessions")),
        [probe]
      )
      const reply = await client.open("bot:fern")
      assert.equal(reply.cursor, 6)
      assert.equal(reply.bot_scope, old.bot_scope)
      assert.equal(reply.lines.at(-1).text, session.latestBotMessage.text)
      assert.equal(reply.bot_activity.preview, session.latestBotMessage.text)
      assert.equal(reply.bot_activity.unread, true)
      assert.equal(requests.filter((r) => r === "GET /v1/sync/bot-sections").length, 1)
      assert.ok(requests.every((r) => r.startsWith("GET ")))
      session.createdAt = "2026-11-21T02:12:01Z"
      await assert.rejects(client.open("bot:fern"), /no longer available/)
      await assert.rejects(client.open(key), /Unknown/)
    }
  )
}

test("bot probes reject extra path components, arbitrary session IDs and replaced owners", async () => {
  const key = "@idle:bot:fern"
  const gate = Promise.withResolvers()
  let owner = { expected: { session: "safe" } }
  let calls = 0
  const poll = watchIdleChat(
    new Map(),
    async (url) => {
      assert.equal(url, "sessions/safe/transcript?limit=1&before=0")
      calls++
      return calls === 1 ? gate.promise : page(5)
    },
    (id) => (id === "fern" ? owner : undefined)
  )
  for (const suffix of [":thread", ":", "/x", "?search", "#", ":12"]) {
    assert.equal(idleTarget(key + suffix), undefined)
    assert.throws(() => poll(key + suffix), /Unknown/)
  }
  assert.throws(() => poll("@idle:bot:safe"), /Unknown/)
  assert.deepEqual(poll(key), { route: key, ok: true, waiting: true })
  owner = { expected: { session: "safe" } }
  gate.resolve(page(132))
  assert.deepEqual(await read(poll, key), { route: key, ok: true, through: 5 })
  assert.equal(calls, 2)
})
