import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { botSetup } from "./bot-home-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const clone = (value) => JSON.parse(JSON.stringify(value).replaceAll("fern", "river"))

async function fixture(t) {
  const sample = botSetup()
  const { routes, session, bot, register } = sample
  const server = await localServer(t, { routes })
  register(server.pages)
  const navigation = server.pages.get("/v1/navigation")
  const roster = server.pages.get("/v1/bots")
  const other = clone(session)
  const river = clone(bot)
  river.name = "River"
  navigation.projects.push(clone(navigation.projects.find((row) => row.id === session.projectId)))
  navigation.workspaces.push(
    clone(navigation.workspaces.find((row) => row.id === session.workspaceId))
  )
  navigation.sessions.push(other)
  roster.push(river)
  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })
  const client = await worktree(server.root)
  t.after(() => client.close())
  const list = await client.open("@bots")
  const first = await client.open("bot:fern")
  const poll = async (key = "@sidebar:bots") => {
    const signal = AbortSignal.timeout(10000)
    let reply
    do {
      reply = await client.open(key)
      if (reply.waiting) await setImmediate(undefined, { signal })
    } while (reply.waiting)
    assert.equal(reply.route, "@sidebar")
    assert.equal(reply.ok, true)
    assert.equal(reply.through, navigation.eventCursor)
    return reply
  }
  server.requests.length = 0
  return { ...server, client, list, first, poll, navigation, other, river, routes, session }
}

test("a visible bot roster updates unread dots, work and previews without fetching anyone's conversations", async (t) => {
  const { list, first, poll, other, requests, client } = await fixture(t)
  assert.ok(list.bot_list)
  other.latestBotMessage = { text: "Ship the update", attachmentNames: [] }
  other.unreadCount = 1
  other.sidebarState = "inProgress"
  const reply = await poll()
  assert.equal(reply.unchanged, true)
  assert.equal(reply.bot_list, list.bot_list)
  const changed = reply.bots.find((row) => row.id === "river")
  assert.equal(changed.unread, true)
  assert.equal(changed.status, "working")
  assert.equal(changed.preview, "Ship the update")
  assert.ok(
    requests.every(
      (path) =>
        path.startsWith("GET ") && !path.includes("sessions/") && !path.includes("bot-sections")
    )
  )
  other.sidebarState = "idle"
  other.unreadCount = 0
  const current = (await poll()).bots.find((row) => row.id === "river")
  assert.equal(current.status, undefined)
  assert.equal(current.unread, undefined)
  assert.equal((await client.open("bot:fern")).bot_scope, first.bot_scope)
})

test("plain workspace polling skips supplemental reads after returning to Code", async (t) => {
  const { poll, requests } = await fixture(t)
  const reply = await poll("@sidebar")
  assert.equal(reply.unchanged, true)
  assert.equal(reply.bots, undefined)
  assert.ok(!requests.includes("GET /v1/navigation") && !requests.includes("GET /v1/bots"))
})

test("bot activity rides the same navigation read as workspace changes", async (t) => {
  const { poll, navigation, other, requests } = await fixture(t)
  navigation.eventCursor++
  other.actionRequired = true
  const reply = await poll()
  assert.ok(Array.isArray(reply.sidebar))
  assert.equal(reply.bots.find((row) => row.id === "river").status, "waiting")
  assert.equal(requests.filter((line) => line === "GET /v1/navigation").length, 1)
})

for (const [what, change] of [
  [
    "archived",
    ({ river }) => {
      river.isArchived = true
    }
  ],
  [
    "foreign",
    ({ river }) => {
      river.serverId = "another"
    }
  ],
  [
    "replaced",
    ({ other }) => {
      other.createdAt = "new"
    }
  ],
  [
    "duplicated",
    ({ navigation, other }) => {
      navigation.sessions.push(structuredClone(other))
    }
  ]
])
  test("ignore bot activity when " + what, async (t) => {
    const f = await fixture(t)
    f.other.latestBotMessage = { text: "not on this roster", attachmentNames: [] }
    change(f)
    const result = await f.poll()
    assert.deepEqual(
      result.bots.map((row) => row.id),
      ["fern"]
    )
    assert.ok(!JSON.stringify(result).includes("not on this roster"))
  })

test("unavailable roster data does not break workspace refresh or leak diagnostics", async (t) => {
  const { poll, navigation, routes, pages } = await fixture(t)
  pages.delete("/v1/bots")
  navigation.eventCursor++
  routes["GET /v1/bots"] = () => ({ status: 500, body: { detail: "private response" } })
  const result = await poll()
  assert.equal(result.bots, undefined)
  assert.ok(Array.isArray(result.sidebar))
  assert.ok(!JSON.stringify(result).includes("private response"))
})

test("a conversation opened before a pending update is consumed supersedes the bot rows", async (t) => {
  const { poll, routes, client, pages } = await fixture(t)
  const bots = pages.get("/v1/bots")
  pages.delete("/v1/bots")
  const fetched = Promise.withResolvers()
  routes["GET /v1/bots"] = () => {
    fetched.resolve()
    return { status: 200, body: bots }
  }
  assert.equal((await client.open("@sidebar:bots")).waiting, true)
  await fetched.promise
  await client.open("bot:fern")
  const result = await poll()
  assert.equal(result.bots, undefined)
})

const river = (result) => result.bots.find((row) => row.id === "river").attention

function attention(session) {
  Object.assign(session, {
    origin: "codevisor",
    latestAttentionSequence: 3,
    lastSeenAttentionSequence: 2,
    unreadCount: 1,
    sidebarState: "unread",
    hasUnreadError: false,
    actionRequired: false,
    latestBotMessage: { text: "A private message", attachmentNames: [] }
  })
}

test("bot alerts retain an opaque key across reloads only for the same verified home", async (t) => {
  const { client, poll, other, session } = await fixture(t)
  attention(other)
  attention(session)
  const initial = await client.open("@bots")
  const { key } = river(initial)
  assert.match(key, /^bot:[a-f0-9-]{36}$/)
  assert.notEqual(key, initial.bots.find((row) => row.id === "fern").attention.key)
  assert.deepEqual(river(initial), {
    key,
    through: 3,
    seen: 2,
    unread: true,
    action: false,
    error: false
  })
  other.pendingPlanApproval = true
  other.hasUnreadError = true
  assert.deepEqual(river(await poll()), {
    key,
    through: 3,
    seen: 2,
    unread: true,
    action: true,
    error: true
  })
  assert.equal(river(await client.open("@bots")).key, key)
  other.createdAt = "replaced"
  assert.notEqual(river(await client.open("@bots")).key, key)
})

test("only verified public attention is attached to a bot row", async (t) => {
  const { client, poll, other } = await fixture(t)
  attention(other)
  for (const change of [
    { metadata: { visible: false } },
    { origin: "other" },
    { lastSeenAttentionSequence: 5 },
    { unreadCount: -1 },
    { hasUnreadError: null }
  ]) {
    const before = structuredClone(other)
    Object.assign(other, change)
    for (const reply of [await client.open("@bots"), await poll()])
      assert.equal(reply.bots.find((row) => row.id === "river").attention, undefined)
    for (const key of Object.keys(change)) delete other[key]
    Object.assign(other, before)
  }
})
