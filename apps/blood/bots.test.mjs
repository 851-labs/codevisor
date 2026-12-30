import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { test } from "node:test"

import { botDirectory } from "./bots.mjs"
import { frameData } from "./frame.mjs"

const info = { kind: "local", id: "machine", machineId: "verified" }
const route = "sessions/session/conversation?limit=32"
const events = "sessions/session/transcript?limit=32"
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
    [events]: { items: [] },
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

test("only an issued bot row can read its conversation and project public timeline events", async () => {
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
  assert.deepEqual(calls.slice(3), ["navigation", "bots", events, route, "navigation", "bots"])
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

const thread = "10000000-0000-4000-8000-000000000000"
const scope = "bot:echo:" + thread
const endpoint = "threads/" + thread + "/messages?limit=32"

function withThread() {
  const state = fixture()
  const owner = { kind: "bot", agentId: "session", botId: "echo", name: "Echo" }
  const peer = { kind: "bot", agentId: "session-b", botId: "bot-b", name: "Pine" }
  state.data[events].items.push({
    id: "event-0",
    sessionId: "session",
    sequence: 0,
    role: "user",
    origin: "event",
    createdAt,
    text:
      '<codevisor-event type="thread.message" threadId="' +
      thread +
      '" from="bot" name="Pine">private</codevisor-event>'
  })
  state.data["bots/echo/threads"] = [{ threadId: thread, participants: [owner, peer] }]
  const messages = (sequences) =>
    sequences.map((sequence) => ({
      threadId: thread,
      from: sequence % 2 ? owner : peer,
      id: "m" + sequence,
      sequence,
      createdAt,
      text: "note" + sequence
    }))
  state.data[endpoint] = { messages: messages([3, 4]), hasMore: true }
  state.data[endpoint + "&before=3"] = { messages: messages([1, 2]), hasMore: false }
  return { ...state, peer }
}

test("visible bot events issue thread routes with strictly adjacent, single use cursors", async () => {
  const { directory, calls } = withThread()
  await directory.load()
  await assert.rejects(directory.open(scope))
  const home = await directory.open("bot:echo")
  assert.equal(home.lines.find((row) => row.marker === "thread").thread, thread)
  assert.equal(JSON.stringify(home).includes("private"), false)
  const count = calls.length
  for (const invalid of [scope + ":1", scope + ":", scope + "X", scope.replace("echo", "other")]) {
    await assert.rejects(directory.open(invalid))
  }
  assert.equal(calls.length, count)
  const newest = await directory.open(scope)
  assert.equal(newest.before, "3")
  assert.equal(newest.thread_title, "Echo & Pine")
  assert.deepEqual(
    newest.lines.map((row) => row.author),
    ["Echo", "Pine"]
  )
  await assert.rejects(directory.open(scope + ":2"))
  const all = await directory.open(scope + ":3")
  assert.equal(all.route, scope)
  assert.equal(all.before, "")
  assert.equal(all.truncated, false)
  assert.deepEqual(
    all.lines.map((row) => row.text),
    ["note1", "note2", "note3", "note4"]
  )
  assert.deepEqual(
    all.lines.map((row) => row.party),
    ["owner", "peer", "owner", "peer"]
  )
  assert.equal(all.lines.filter((row) => row.stamp).length, 1)
  await assert.rejects(directory.open(scope + ":3"))
  assert.equal(calls.filter((path) => path.startsWith(endpoint)).length, 2)
})

test("thread pagination rejects identity drift and reused messages across pages", async () => {
  for (const drift of [true, false]) {
    const { directory, data, peer } = withThread()
    await directory.load()
    await directory.conversation("echo")
    await directory.open(scope)
    if (drift) peer.agentId = "replacement"
    else data[endpoint + "&before=3"].messages[0].id = "M3"
    await assert.rejects(
      directory.open(scope + ":3"),
      drift ? /participants changed/ : /Invalid thread history/
    )
  }
})

test("a roster reload invalidates an outstanding verified bot thread", async () => {
  const { directory, data } = withThread()
  await directory.load()
  await directory.conversation("echo")
  const requested = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const page = data[endpoint]
  Object.defineProperty(data, endpoint, {
    get() {
      requested.resolve()
      return gate.promise
    }
  })
  const pending = directory.open(scope)
  await requested.promise
  await directory.load()
  gate.resolve(page)
  await assert.rejects(pending, /Superseded/)
  await assert.rejects(directory.open(scope))
})

test("thread frames require an exact event and the corresponding transcript header", async () => {
  const { directory } = withThread()
  const open = (id) => (id === "@bots" ? directory.load() : directory.open(id))
  const options = { ...frame, thread: [thread] }
  const nav = { bot_access: true }
  const result = await frameData(options, nav, open)
  assert.equal(result.page.route, "bot:echo")
  assert.equal(result.thread, thread)
  assert.equal(result.thread_page.route, scope)
  for (const value of [[thread, thread], ["bogus"], [thread.replace("1", "2")]]) {
    await assert.rejects(frameData({ ...frame, thread: value }, nav, open))
  }
  await assert.rejects(
    frameData(options, nav, (id) => (id === scope ? { ok: true, route: id } : open(id))),
    /unavailable/
  )
  await assert.rejects(frameData({ ...options, bots: undefined }, nav, open), /--bots/)
})

test("the bot editor follows the original active session across list refresh only", async () => {
  const { directory, navigation } = fixture()
  await directory.load()
  const one = await directory.open("bot:echo")
  assert.ok(one.bot_scope)
  assert.equal(one.ticket, undefined)
  await directory.load()
  assert.equal((await directory.open("bot:echo")).bot_scope, one.bot_scope)
  navigation.sessions[0].createdAt = "2026-02-02T02:00:00Z"
  await assert.rejects(directory.open("bot:echo"))
  await directory.load()
  assert.notEqual((await directory.open("bot:echo")).bot_scope, one.bot_scope)
})

test("bot frame drafts require a verified active home and are isolated from thread navigation", async () => {
  const { directory } = fixture()
  const open = (id) => (id === "@bots" ? directory.load() : directory.open(id))
  const nav = { bot_access: true }
  const options = { ...frame, worktree: true, "draft-stdin": true }
  const draft = "First draft\n  second line  "
  const result = await frameData(options, nav, open, Readable.from(Buffer.from(draft)))
  assert.equal(result.draft, draft)
  assert.ok(result.page.bot_scope)
  assert.equal(result.page.ticket, undefined)

  const invalid = async (id) => ({ ...(await open(id)), bot_scope: undefined })
  await assert.rejects(frameData(options, nav, invalid), /active bot composer/)
  await assert.rejects(frameData({ ...options, thread: [thread] }, nav, open), /--bots/)
  await assert.rejects(
    frameData({ ...frame, worktree: true, thread: [thread], attachment: ["missing"] }, nav, open),
    /--bots/
  )
})

test("Info is restricted to the verified active bot home and keeps machine and model artwork", async () => {
  const { navigation, directory, data, calls } = fixture()
  navigation.projects[0].name = "Desk"
  navigation.sessions[0].harnessId = "codex"
  data["workspaces/workspace/size"] = { bytes: 16384 }
  await directory.load()
  await assert.rejects(directory.panel("info:bot:echo"))
  await directory.conversation("echo")
  await assert.rejects(directory.panel("info:bot:session"))
  await assert.rejects(directory.panel("info:bot:ECHO"))
  assert.equal(calls.includes("workspaces/workspace/size"), false)
  const open = (key) => {
    if (key === "@bots") return directory.load()
    return key.startsWith("info:") ? directory.panel(key) : directory.open(key)
  }
  const value = await frameData(
    { ...frame, worktree: true, info: [true] },
    {
      bot_access: true,
      machine: "Studio",
      symbol: "macstudio",
      harnesses: ["codex"],
      artwork: [[1]],
      workspaces: [{ name: "Other" }]
    },
    open
  )
  assert.equal(value.bots.bots[0].harness, "codex")
  assert.equal(value.info.route, "info:bot:echo")
  assert.equal(value.info.details.project, "Desk")
  assert.equal(value.info.details.size, "16 kB")
  assert.equal(value.navigation.machine, "Studio")
  assert.equal(value.navigation.symbol, "macstudio")
  assert.deepEqual(value.navigation.artwork, [[1]])
  assert.equal(value.navigation.workspaces, undefined)
  assert.equal(calls.filter((key) => key === "workspaces/workspace/size").length, 1)
})

test("bot Info and gallery replies cannot cross a fresh roster or a new owner", async () => {
  for (const section of ["info", "media", "links"]) {
    const { directory, navigation, data, bot } = fixture()
    navigation.projects[0].name = "Desk"
    const path = "workspaces/workspace/" + (section === "info" ? "size" : section + "?limit=60")
    const value = { bytes: 0, links: [{ url: "https://example.org/" }], media: [] }
    data[path] = value
    await directory.load()
    await directory.conversation("echo")
    const panelId = section + ":bot:echo"
    const panel = await directory.panel(panelId)
    assert.equal(panel.route, panelId)
    if (section === "media") assert.deepEqual(panel.entries, [])
    if (section === "links") assert.equal(panel.entries[0].title, "example.org")
    const start = Promise.withResolvers()
    const gate = Promise.withResolvers()
    Object.defineProperty(data, path, {
      get() {
        start.resolve()
        return gate.promise
      }
    })
    const pending = directory.panel(panelId)
    await start.promise
    if (section === "links") await directory.load()
    else bot.isArchived = true
    gate.resolve(value)
    await assert.rejects(pending)
  }
})

test("archived conversations expose no active workspace details or media", async () => {
  const { directory, bot, calls } = fixture()
  bot.isArchived = true
  bot.archivedAt = createdAt
  await directory.load()
  await directory.conversation("echo")
  for (const key of ["info", "media", "links", "tree"])
    await assert.rejects(directory.panel(key + ":bot:echo"))
  assert.equal(
    calls.some((key) => key.startsWith("workspaces/")),
    false
  )
})

function pagedBot() {
  const state = fixture()
  const { data } = state
  const tail = data[route]
  const row = tail.messages[0]
  const message = (sequence, text = "Message " + sequence) => ({
    ...row,
    id: "msg-" + sequence,
    sequence,
    text
  })
  tail.messages = [message(5), message(4)]
  tail.hasMore = true
  const path = route + "&before=4"
  const older = { messages: [message(3), message(2)], hasMore: true, working: false }
  data[path] = older
  data[route + "&before=2"] = { ...older, messages: [message(1)], hasMore: false }
  data[events].eventCursor = 5
  return { ...state, tail, older, path, message }
}

function earlier(page) {
  return "bot-history:" + page.route + ":" + page.before
}

test("load earlier bot messages with single-use cursors and retain them when a reply arrives", async () => {
  const { directory, tail, message, calls } = pagedBot()
  await directory.load()
  const newest = await directory.open("bot:echo")
  const n = calls.length
  assert.ok(newest.before)
  await assert.rejects(directory.earlier(earlier(newest).replace("echo", "elsewhere")))
  await assert.rejects(directory.earlier("bot-history:bot:echo:4"))
  assert.equal(n, calls.length)
  const middle = await directory.earlier(earlier(newest))
  assert.equal(middle.history_request, newest.before)
  assert.equal(middle.bot_scope, newest.bot_scope)
  assert.equal(middle.cursor, 5)
  assert.ok(middle.before && middle.before !== newest.before)
  await assert.rejects(directory.earlier(earlier(newest)))
  const all = await directory.earlier(earlier(middle))
  assert.deepEqual(
    all.lines.map((x) => x.text),
    [1, 2, 3, 4, 5].map((x) => "Message " + x)
  )
  assert.equal(all.lines.filter((x) => x.stamp).length, 1)
  assert.equal(all.truncated, false)
  assert.equal(all.before, undefined)
  tail.messages = [message(5), message(6)]
  const refreshed = await directory.open("bot:echo")
  assert.deepEqual(
    refreshed.lines.map((x) => x.text),
    [1, 2, 3, 4, 5, 6].map((x) => "Message " + x)
  )
  assert.equal(refreshed.before, undefined)
  await directory.load()
  await assert.rejects(directory.earlier(earlier(middle)))
  const reopened = await directory.open("bot:echo")
  assert.deepEqual(reopened.lines, refreshed.lines)
  tail.messages = [message(10)]
  const gap = await directory.open("bot:echo")
  assert.deepEqual(
    gap.lines.map((x) => x.text),
    ["Message 10"]
  )
  assert.ok(gap.before)
})

test("earlier bot history refuses invalid boundaries and unverified messages without losing retry", async () => {
  const { directory, older, message } = pagedBot()
  await directory.load()
  const newest = await directory.open("bot:echo")
  for (const row of [
    message(4),
    message(1),
    { ...message(2), sessionId: "other" },
    { ...message(2), id: "MSG-5" },
    message(2, "<codevisor-event secret>")
  ]) {
    older.messages = [row]
    await assert.rejects(directory.earlier(earlier(newest)))
  }
  older.messages = [message(2, "Read [notes](private/file.md)")]
  const result = await directory.earlier(earlier(newest))
  assert.equal(result.lines[0].text, "Read notes")
  assert.equal(result.lines.length, 3)
  assert.equal(JSON.stringify(result).includes("private"), false)
})

test("earlier bot history checks the roster before and after paging", async () => {
  for (const during of [false, true]) {
    const { directory, navigation, calls, path, data, older } = pagedBot()
    await directory.load()
    const newest = await directory.open("bot:echo")
    const replace = () => {
      navigation.sessions[0].createdAt = "2026-05-01T00:00:00Z"
    }
    if (during)
      data[path] = {
        ...older,
        get messages() {
          replace()
          return older.messages
        }
      }
    else replace()
    await assert.rejects(directory.earlier(earlier(newest)))
    assert.equal(calls.includes(path), during)
  }
})
