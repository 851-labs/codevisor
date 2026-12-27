import assert from "node:assert/strict"
import { test } from "node:test"

import { botDirectory } from "./bots.mjs"
import { frameData } from "./frame.mjs"

const info = { kind: "local", id: "machine", machineId: "verified" }
const route = "sessions/session/conversation?limit=32"
const createdAt = "2026-01-01T01:00:00Z"
const identity = { createdAt, serverId: info.id, projectId: "project", workspaceId: "workspace" }
const frame = { size: "1280x820", scale: "2", bots: [true] }

function fixture() {
  const bot = { id: "echo", name: "Echo", isArchived: false, sessionId: "session", ...identity }
  const navigation = {
    projects: [{ id: "project", isBot: true, createdAt }],
    workspaces: [{ ...identity, id: "workspace", mainSessionId: "session", isArchived: false }],
    sessions: [{ ...identity, id: "session", agentSessionId: "private" }]
  }
  const page = {
    messages: [
      { id: "a", sessionId: "session", sequence: 1, sender: "bot", text: "Hello", createdAt }
    ],
    working: false,
    hasMore: false
  }
  const data = {
    navigation,
    bots: [bot],
    "sync/bot-sections": { namespace: "bot-sections", entries: [] },
    [route]: page
  }
  const opened = Promise.withResolvers()
  const calls = []
  const directory = botDirectory(info, async (path) => {
    assert.ok(Object.hasOwn(data, path), "unexpected request " + path)
    calls.push(path)
    if (path === route) opened.resolve()
    return structuredClone(await data[path])
  })
  return { directory, data, calls, bot, navigation, reading: opened.promise }
}

test("only an issued bot row can read the client conversation and never its underlying session", async () => {
  const { directory, calls } = fixture()
  await assert.rejects(directory.conversation("echo"))
  assert.deepEqual(calls, [])
  const list = await directory.load()
  assert.deepEqual(
    list.bots.map((r) => r.id),
    ["echo"]
  )
  assert.equal(list.route, "@bots")
  await assert.rejects(directory.conversation("ECHO"))
  await assert.rejects(directory.conversation("session"))
  assert.deepEqual(calls, ["navigation", "bots", "sync/bot-sections"])
  const result = await directory.conversation("echo")
  assert.equal(result.route, "bot:echo")
  assert.equal(result.lines[0].text, "Hello")
  assert.equal(JSON.stringify(result).includes("private"), false)
  assert.deepEqual(calls.slice(3), ["navigation", "bots", route, "navigation", "bots"])
})

test("a replaced conversation fails before the conversation request starts", async () => {
  const { directory, calls, navigation } = fixture()
  await directory.load()
  navigation.sessions[0].createdAt = "2026-02-01T10:30:00Z"
  await assert.rejects(directory.conversation("echo"))
  assert.ok(!calls.includes(route))
})

test("in-flight bot reads cannot cross archival or roster replacement", async () => {
  for (const archive of [true, false]) {
    const { directory, data, bot, reading } = fixture()
    await directory.load()
    const gate = Promise.withResolvers()
    const page = data[route]
    data[route] = gate.promise
    const pending = directory.conversation("echo")
    await reading
    if (archive) bot.isArchived = true
    else await directory.load()
    gate.resolve(page)
    await assert.rejects(pending)
  }
})

test("a later empty roster wins over a stale result", async () => {
  const { directory, data } = fixture()
  const gate = Promise.withResolvers()
  const old = data.bots
  data.bots = gate.promise
  const pending = directory.load()
  data.bots = []
  const latest = await directory.load()
  assert.deepEqual(latest.bots, [])
  gate.resolve(old)
  await assert.rejects(pending)
  await assert.rejects(directory.conversation("echo"))
})

test("a bot frame loads the first non-archived bot through a verified reader", async () => {
  const rows = [{ id: "old", archived: true }, { id: "visible" }]
  const open = async (key) =>
    key === "@bots" ? { route: key, ok: true, bots: rows } : { route: key, ok: true, lines: [] }
  const navigation = { bot_access: true }
  const result = await frameData(frame, navigation, open)
  assert.equal(result.page.route, "bot:visible")
  assert.equal(result.bots.bots, rows)
  rows.pop()
  assert.equal((await frameData(frame, navigation, open)).page, undefined)
  rows.push({ id: "new" })
  await assert.rejects(
    frameData(frame, navigation, async (id) => (id === "@bots" ? open(id) : open("bot:other")))
  )
})

test("conflicting bot frames fail before reads and never consume drafts", async () => {
  const calls = []
  const open = async (id) => {
    calls.push(id)
  }
  await assert.rejects(frameData(frame, {}, open))
  for (const extra of [
    { tab: "chat" },
    { harness: "codex" },
    { inspector: true },
    { "draft-stdin": true },
    { models: true },
    { attachment: ["a"] },
    { worked: "1" },
    { bots: [true, true] }
  ]) {
    await assert.rejects(frameData({ ...frame, ...extra }, { bot_access: true }, open), /--bots/)
  }
  assert.deepEqual(calls, [])
})
