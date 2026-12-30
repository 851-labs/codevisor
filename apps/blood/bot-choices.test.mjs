import assert from "node:assert/strict"
import { test } from "node:test"

import { botDirectory } from "./bots.mjs"

const createdAt = "2026-10-03T10:00:00Z"
const later = "2026-10-04T10:00:00Z"
const sections = "sync/bot-sections"
const handle = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

test("choices expose only active destinations in Swift's flat conversation order", async () => {
  const { directory, add, data, calls, deliveries } = fixture()
  add("z", "Aster")
  add("a", "Zephyr")
  const { bot, session } = add("hidden", "  Work\nBot ", "2000000000008")
  Object.assign(bot, { symbolName: "hammer", rootPath: "/private/desk", about: "Instructions" })
  Object.assign(session, {
    harnessId: "codex",
    agentSessionId: "private",
    latestBotMessage: { text: "Private preview" },
    sidebarState: "inProgress",
    unreadCount: 1
  })
  group(data, "hidden")
  add("past", "Archived").bot.isArchived = true
  add("remote", "Remote").bot.serverId = "other"
  add("broken", "Broken").workspace.mainSessionId = "missing"

  const reply = await directory.choices()
  const ids = reply.bots.map((row) => row.id)
  for (const id of ids) assert.match(id, handle)
  assert.equal(new Set(ids).size, 3)
  assert.deepEqual(reply, {
    route: "@bot-choices",
    ok: true,
    bots: [
      { id: ids[0], name: "Work Bot", symbol: "hammer" },
      { id: ids[1], name: "Zephyr", symbol: "sparkles" },
      { id: ids[2], name: "Aster", symbol: "sparkles" }
    ]
  })
  await assert.rejects(directory.open("bot:hidden"), /Unknown bot conversation/)
  for (const token of ["hidden", "bot:hidden", ids[0] + " ", [ids[0]]])
    await assert.rejects(directory.jump(token), /Unknown bot choice/)
  assert.deepEqual(calls, ["navigation", "bots"])
  assert.deepEqual(deliveries, [])
})

test("jump installs the fresh grouped directory and waits for open to read the chat", async () => {
  const { directory, add, data, calls, deliveries } = fixture()
  const { bot, session } = add("target", "Same", "2000000000008")
  add("other", "Same")
  add("past", "Past").bot.isArchived = true
  const [choice, sibling] = (await directory.choices()).bots
  const token = choice.id

  group(data, "target")
  bot.name = "Updated"
  session.harnessId = "codex"
  session.latestBotMessage = { text: "A fresh preview" }
  session.actionRequired = true
  const reply = await directory.jump(token)
  assert.match(reply.bot_list, /^[0-9a-f-]{36}$/)
  assert.notEqual(reply.bot_list, token)
  assert.deepEqual(reply, {
    bot_list: reply.bot_list,
    route: "@bot-jump:" + token,
    ok: true,
    selected_bot: "target",
    bot_sections: [{ key: "section:work", title: "Work" }],
    bots: [
      { id: "other", name: "Same", symbol: "sparkles" },
      {
        id: "target",
        name: "Updated",
        symbol: "sparkles",
        harness: "codex",
        status: "waiting",
        preview: "A fresh preview",
        section: "section:work",
        heading: "Work"
      },
      {
        id: "past",
        name: "Past",
        symbol: "sparkles",
        archived: true,
        section: "archived",
        heading: "Archived"
      }
    ]
  })
  for (const key of [token, sibling.id]) await assert.rejects(directory.jump(key), /Unknown/)
  assert.deepEqual(calls, ["navigation", "bots", "navigation", "bots", sections])
  assert.deepEqual(deliveries, [])

  const home = await directory.open("bot:" + reply.selected_bot)
  assert.equal(home.route, "bot:target")
  assert.match(home.bot_scope, handle)
  assert.notEqual(home.bot_scope, token)
  assert.equal(deliveries.length, 1)
  assert.equal((await directory.open("bot:other")).route, "bot:other")
  assert.equal((await directory.open("bot:past")).bot_scope, undefined)
})

test("only successful offers replace the previous handles, even for empty lists", async () => {
  const { directory, add, data, calls } = fixture()
  const { bot } = add("fern")
  const [first] = (await directory.choices()).bots
  const [second] = (await directory.choices()).bots
  assert.notEqual(first.id, second.id)
  const count = calls.length
  await assert.rejects(directory.jump(first.id), /Unknown/)
  assert.equal(calls.length, count)

  const { navigation } = data
  data.navigation = null
  await assert.rejects(directory.choices(), /Invalid bot list/)
  data.navigation = navigation
  assert.equal((await directory.jump(second.id)).selected_bot, "fern")

  const [latest] = (await directory.choices()).bots
  bot.isArchived = true
  assert.deepEqual(await directory.choices(), { route: "@bot-choices", ok: true, bots: [] })
  bot.isArchived = false
  await assert.rejects(directory.jump(latest.id), /Unknown/)
})

test("a jump cannot substitute a replacement, archive, alias or competing home", async () => {
  const changes = {
    machine: ({ info }) => {
      info.machineId = "replacement"
    },
    archive: ({ bot }) => {
      bot.isArchived = true
    },
    removed: ({ data }) => data.bots.shift(),
    substituted: ({ bot, workspace, session }) => {
      bot.sessionId = "replacement"
      workspace.mainSessionId = "replacement"
      session.id = "replacement"
    },
    ambiguous: ({ add }) => {
      add("alias").bot.id = "TARGET"
    },
    conflict: ({ session, add }) => {
      add("competitor").bot.sessionId = session.id.toUpperCase()
    }
  }
  for (const key of ["bot", "project", "workspace", "session"]) {
    changes[key] = (target) => {
      target[key].createdAt = later
    }
  }

  for (const [reason, change] of Object.entries(changes)) {
    const { directory, add, info, data, deliveries } = fixture()
    const target = add("target", "Shared", "2000000000008")
    add("other", "Shared")
    const [choice] = (await directory.choices()).bots
    change({ ...target, data, info, add })
    await assert.rejects(directory.jump(choice.id), /no longer available/, reason)
    await assert.rejects(directory.open("bot:other"), /Unknown bot conversation/, reason)
    assert.deepEqual(deliveries, [], reason)
  }
})

test("listing during a thread read and a failed jump preserve the cursor and editor", async () => {
  const { directory, add, data, hold, calls, deliveries } = fixture()
  const owner = add("fern", "Fern")
  const thread = addThread(data, owner)
  await directory.load()
  const home = await directory.open("bot:fern")
  const gate = hold(thread.path)
  const reading = directory.open(thread.route)
  await gate.started

  const target = add("new", "New", "2000000000008")
  const [choice] = (await directory.choices()).bots
  await assert.rejects(directory.open("bot:new"), /Unknown bot conversation/)
  gate.release()
  const newest = await reading
  assert.equal(newest.before, "2")

  target.session.createdAt = later
  const count = calls.length
  await assert.rejects(directory.jump(choice.id), /no longer available/)
  await assert.rejects(directory.open("bot:new"), /Unknown bot conversation/)
  assert.deepEqual(calls.slice(count), ["navigation", "bots", sections])
  assert.equal(deliveries.length, 1)
  await deliveries[0]()

  const earlier = await directory.open(thread.route + ":" + newest.before)
  assert.deepEqual(
    earlier.lines.map((line) => line.text),
    ["First", "Second"]
  )
  assert.equal((await directory.open("bot:fern")).bot_scope, home.bot_scope)
})

test("only unchanged editors survive a successful jump", async () => {
  const { directory, add, deliveries } = fixture()
  add("fern")
  const { session } = add("pine")
  await directory.load()
  const fern = await directory.open("bot:fern")
  const pine = await directory.open("bot:pine")
  const [choice] = (await directory.choices()).bots
  session.createdAt = later

  await directory.jump(choice.id)
  await deliveries[0]()
  await assert.rejects(deliveries[1](), /Bot editor changed/)
  assert.equal((await directory.open("bot:fern")).bot_scope, fern.bot_scope)
  assert.notEqual((await directory.open("bot:pine")).bot_scope, pine.bot_scope)
})

test("late choices cannot replace a newer offer or cancel an ordinary directory load", async () => {
  const { directory, add, hold } = fixture()
  add("fern")
  const loading = hold(sections)
  const roster = directory.load()
  await loading.started
  const listing = hold("bots")
  const old = assert.rejects(directory.choices(), /Superseded/)
  await listing.started

  add("pine", "Pine", "2000000000008")
  const [current] = (await directory.choices()).bots
  listing.release()
  await old
  loading.release()
  assert.deepEqual(
    (await roster).bots.map((row) => row.id),
    ["fern"]
  )
  await assert.rejects(directory.open("bot:pine"), /Unknown bot conversation/)
  assert.equal((await directory.jump(current.id)).selected_bot, "pine")
})

test("a fresh offer revokes an in-flight jump before it can install any routes", async () => {
  const { directory, add, hold } = fixture()
  add("fern")
  const [original] = (await directory.choices()).bots
  const gate = hold(sections)
  const jump = assert.rejects(directory.jump(original.id), /Superseded/)
  await gate.started
  await assert.rejects(directory.jump(original.id), /Unknown/)
  const [fresh] = (await directory.choices()).bots
  gate.release()
  await jump
  await assert.rejects(directory.open("bot:fern"), /Unknown bot conversation/)
  assert.equal((await directory.jump(fresh.id)).selected_bot, "fern")
})

test("a jump and a load cannot overwrite a later successful directory change", async () => {
  for (const jumpFirst of [true, false]) {
    const { directory, add, hold } = fixture()
    add("fern")
    const [choice] = (await directory.choices()).bots
    const gate = hold(sections)
    const jump = () => directory.jump(choice.id)
    const first = jumpFirst ? jump : directory.load
    const second = jumpFirst ? directory.load : jump
    const stale = assert.rejects(first(), /Superseded/)
    await gate.started
    add("pine")
    await second()
    gate.release()
    await stale
    assert.equal((await directory.open("bot:pine")).route, "bot:pine")
  }
})

test("36px choice portraits keep the roster and conversation artwork intact", async () => {
  const { directory, add } = fixture()
  add("fern").bot.mascot = { color: "sky" }
  const [choice] = (await directory.choices()).bots
  const badge = Buffer.from(choice.badge, "base64")
  assert.equal(badge.length, 18 * 18 * 4)
  assert.equal(badge[3], 0)
  assert.equal(badge[(9 * 18 + 9) * 4 + 3], 255)
  assert.equal(choice.side, 36)
  const pixels = Buffer.from(choice.figure, "base64")
  assert.equal(pixels.length, 36 * 36 * 4)
  assert.equal(pixels[3], 0)
  assert.equal(pixels[(36 * 18 + 18) * 4 + 3], 255)

  const [row] = (await directory.jump(choice.id)).bots
  assert.equal(row.side, 96)
  assert.equal(Buffer.from(row.figure, "base64").length, 96 * 96 * 4)
  const home = await directory.open("bot:fern")
  assert.equal(Buffer.from(home.portrait, "base64").length, 88 * 88 * 4)
})

test("palette portraits use only the installed roster and preserve an open thread", async () => {
  const { directory, add, data, calls } = fixture()
  const member = add("fern", "Fern")
  member.bot.mascot = { color: "sky", private: "secret" }
  addThread(data, member)
  const past = add("old").bot
  past.isArchived = true
  past.mascot = { color: "sky" }
  add("unpainted")
  await directory.load()
  await directory.open("bot:fern")
  const before = calls.length
  member.bot.mascot = undefined
  const result = await directory.portraits()
  assert.equal(calls.length, before)
  assert.equal(result.route, "@bot-portraits")
  assert.equal(result.ok, true)
  const [icon] = result.bots
  assert.deepEqual(result.bots, [
    {
      id: "fern",
      name: "Fern",
      symbol: "sparkles",
      side: 36,
      figure: icon.figure,
      badge: icon.badge
    }
  ])
  assert.equal(Buffer.from(icon.figure, "base64").length, 36 * 36 * 4)
  assert.equal((await directory.open("bot:fern:room")).ok, true)
  await directory.load()
  assert.deepEqual((await directory.portraits()).bots, [])
})

test("a roster replacement revokes in-flight portraits even with identical ids", async () => {
  const { directory, add } = fixture()
  add("fern").bot.mascot = { color: "sky" }
  const [choice] = (await directory.choices()).bots
  await directory.jump(choice.id)
  const [portrait] = (await directory.portraits()).bots
  assert.equal(portrait.figure, choice.figure)
  assert.equal(portrait.badge, choice.badge)
  const previous = assert.rejects(directory.portraits(), /Superseded/)
  await directory.load()
  await previous
})

test("128 portraits stay within the reader budget and a displaced choice cannot jump", async () => {
  const { directory, add } = fixture()
  const members = Array.from({ length: 129 }, (_, index) => {
    const id = "b" + String(index).padStart(3, "0")
    const member = add(id, id + "界".repeat(252))
    member.bot.mascot = { color: "sky" }
    return member
  })
  const reply = await directory.choices()
  assert.equal(reply.bots.length, 128)
  assert.ok(Buffer.byteLength(JSON.stringify(reply)) + 1 < 2 ** 20)
  let pixels = 0
  for (const { side, figure, badge } of reply.bots) {
    assert.ok(side > 0 && side <= 36)
    assert.equal(Buffer.from(figure, "base64").length, side * side * 4)
    pixels += side * side + (badge ? Buffer.from(badge, "base64").length / 4 : 0)
  }
  assert.ok(pixels <= 110000)
  const last = reply.bots.at(-1)
  assert.equal(last.name.slice(0, 4), "b127")
  members[128].workspace.sidebarPosition = "2000000000008"
  await assert.rejects(directory.jump(last.id), /no longer available/)
})

function fixture() {
  const info = { kind: "local", id: "server", machineId: "machine" }
  const navigation = { projects: [], workspaces: [], sessions: [] }
  const data = { navigation, bots: [], [sections]: { namespace: "bot-sections", entries: [] } }
  const calls = []
  const deliveries = []
  const gates = new Map()

  function hold(path) {
    const start = Promise.withResolvers()
    const resume = Promise.withResolvers()
    gates.set(path, { start, resume })
    return { started: start.promise, release: resume.resolve }
  }

  async function get(path) {
    calls.push(path)
    assert.ok(Object.hasOwn(data, path), "Unexpected read " + path)
    const result = structuredClone(data[path])
    const gate = gates.get(path)
    if (gate) {
      gates.delete(path)
      gate.start.resolve()
      await gate.resume.promise
    }
    return result
  }

  function add(id, name = id, sidebarPosition = "8000000000008") {
    const projectId = "project-" + id
    const workspaceId = "workspace-" + id
    const sessionId = "session-" + id
    const owner = { serverId: info.id, projectId, workspaceId, createdAt }
    const bot = { ...owner, id, name, sessionId, isArchived: false }
    const project = { id: projectId, isBot: true, createdAt }
    const workspace = {
      ...owner,
      id: workspaceId,
      mainSessionId: sessionId,
      sidebarPosition,
      isArchived: false
    }
    const session = { ...owner, id: sessionId }
    data.bots.push(bot)
    navigation.projects.push(project)
    navigation.workspaces.push(workspace)
    navigation.sessions.push(session)

    const path = "sessions/" + sessionId
    const transcript = { items: [] }
    data[path + "/transcript?limit=32"] = transcript
    data[path + "/conversation?limit=32"] = { messages: [], working: false, hasMore: false }
    return { bot, project, workspace, session, transcript }
  }

  const directory = botDirectory(info, get, {
    offerBot(_editor, _listing, _page, _get, verify) {
      deliveries.push(verify)
      return {}
    }
  })
  return { directory, add, hold, info, data, calls, deliveries }
}

function group(data, id) {
  const timestamp = { wallMs: 1, counter: 0, deviceId: "client" }
  data[sections].entries.push(
    { key: "section:work", value: { name: "Work", position: "8000000000008" }, timestamp },
    { key: "member:" + id, value: { section: "work" }, timestamp }
  )
}

function addThread(data, { bot, session, transcript }) {
  const threadId = "room"
  const owner = { kind: "bot", botId: bot.id, agentId: session.id, name: bot.name }
  const peer = { kind: "bot", botId: "pine", agentId: "session-pine", name: "Pine" }
  transcript.items.push({
    id: "event",
    sessionId: session.id,
    sequence: 1,
    role: "user",
    origin: "event",
    createdAt,
    text: '<codevisor-event type="thread.message" threadId="room" from="bot" name="Pine"></codevisor-event>'
  })
  data["bots/" + bot.id + "/threads"] = [{ threadId, participants: [owner, peer] }]
  const path = "threads/" + threadId + "/messages?limit=32"
  const first = { threadId, id: "first", sequence: 1, from: owner, text: "First", createdAt }
  const second = { threadId, id: "second", sequence: 2, from: peer, text: "Second", createdAt }
  data[path] = { messages: [second], hasMore: true }
  data[path + "&before=2"] = { messages: [first], hasMore: false }
  return { route: "bot:" + bot.id + ":" + threadId, path }
}
