import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botDirectory } from "./bots.mjs"

const denied = { ok: false, route: "@bot-read" }

async function fixture({ unread = false, interactive = true } = {}) {
  const { bot, session, register, conversation } = botSetup()
  const pages = new Map([["/v1/navigation", { sessions: [], projects: [], workspaces: [] }]])
  register(pages)
  Object.assign(session, {
    origin: "codevisor",
    latestAttentionSequence: 5,
    lastSeenAttentionSequence: unread ? 4 : 5,
    unreadCount: unread ? 1 : 0,
    actionRequired: false,
    hasUnreadError: false,
    sidebarState: unread ? "unread" : "idle",
    latestBotMessage: { text: "Hello", attachmentNames: [] }
  })
  const sent = []
  const hook = {}
  const get = async (path) => structuredClone(pages.get("/v1/" + path.split("?")[0]))
  const post = async (path, body) => {
    sent.push({ path, body })
    const mark = path.endsWith("/unread")
    Object.assign(session, {
      unreadCount: mark ? 1 : 0,
      sidebarState: mark ? "unread" : "idle",
      lastSeenAttentionSequence: mark ? session.lastSeenAttentionSequence : body.throughSequence,
      hasUnreadError: false
    })
    return hook.respond ? hook.respond() : structuredClone(session)
  }
  const directory = botDirectory(
    { kind: "local", id: "local", machineId: "test" },
    get,
    undefined,
    interactive ? post : undefined
  )
  const reload = async () => (await directory.load()).bots[0]
  const poll = async () => (await directory.watch()(await get("navigation")))()?.bots[0]
  const row = await reload()
  const mark = (item = row, action = item.unread ? "read" : "unread") =>
    directory.read("@bot-read:" + action + ":" + item.attention.ticket)
  return { directory, hook, bot, session, conversation, sent, row, reload, poll, mark }
}

test("manually marking a bot unread and read preserves the cursor and rotates its ticket", async () => {
  const { mark, row, sent, poll, session } = await fixture()
  assert.equal((await poll()).attention.ticket, row.attention.ticket)
  assert.equal((await mark()).ok, true)
  assert.deepEqual(await mark(), denied)
  const changed = await poll()
  assert.equal(changed.unread, true)
  assert.notEqual(changed.attention.ticket, row.attention.ticket)
  assert.equal(session.lastSeenAttentionSequence, 5)
  assert.equal((await mark(changed)).ok, true)
  assert.deepEqual(await mark(changed), denied)
  assert.deepEqual(sent, [
    { path: "sessions/fern-session/unread", body: {} },
    { path: "sessions/fern-session/read", body: { throughSequence: 5 } }
  ])
  assert.equal((await poll()).unread, undefined)
})

test("view-only bot lists have no manual marks", async () => {
  const { directory, row, poll } = await fixture({ interactive: false })
  assert.equal(row.attention.ticket, undefined)
  assert.equal((await poll()).attention.ticket, undefined)
  assert.equal(directory.read, undefined)
})

for (const [name, change] of [
  ["attention advanced", ({ session }) => session.latestAttentionSequence++],
  ["read elsewhere", ({ session }) => (session.unreadCount = 0)],
  ["new error", ({ session }) => (session.hasUnreadError = true)],
  ["approval", ({ session }) => (session.pendingPlanApproval = true)],
  ["replacement", ({ session }) => (session.createdAt = "different")],
  ["archive", ({ bot }) => (bot.isArchived = true)],
  ["private session", ({ session }) => (session.visible = false)],
  ["another server", ({ bot }) => (bot.serverId = "other")],
  ["reload", async ({ reload }) => reload()]
])
  test("ignore stale bot marks after " + name, async () => {
    const state = await fixture({ unread: true })
    await change(state)
    assert.deepEqual(await state.mark(), denied)
    assert.deepEqual(state.sent, [])
  })

test("reject forged or reinterpreted tickets without consuming a legitimate choice", async () => {
  const { mark, row, directory, sent } = await fixture()
  for (const text of [
    "read:" + row.attention.ticket,
    "unread:" + row.attention.key,
    "unread:" + row.attention.ticket + ":more"
  ]) {
    assert.deepEqual(await directory.read("@bot-read:" + text), denied)
  }
  assert.equal(sent.length, 0)
  assert.equal((await mark()).ok, true)
})

for (const [name, reply] of [
  [
    "lost receipt",
    () => {
      throw Error("unknown")
    }
  ],
  ["foreign owner", (session) => ({ ...session, workspaceId: "other" })],
  ["unconfirmed flag", (session) => ({ ...session, unreadCount: 0 })],
  ["later reply", (session) => ({ ...session, latestAttentionSequence: 6 })]
])
  test("manual bot mark fails safely after " + name, async () => {
    const { session, hook, sent, mark } = await fixture()
    hook.respond = () => reply(session)
    assert.deepEqual(await mark(), denied)
    assert.deepEqual(await mark(), denied)
    assert.equal(sent.length, 1)
  })

test("opening a manually unread bot can acknowledge the displayed reply at the same cursor", async () => {
  const { mark, directory, session, sent } = await fixture()
  assert.equal((await mark()).ok, true)
  const page = await directory.conversation("fern")
  assert.equal(page.read_sequence, 5)
  assert.ok(page.bot_read)
  assert.equal((await directory.read("@bot-read:" + page.bot_read)).ok, true)
  assert.equal(session.unreadCount, 0)
  assert.deepEqual(sent.at(-1), {
    path: "sessions/fern-session/read",
    body: { throughSequence: 5 }
  })
})

test("two clicks while saving result in one write and an unconfirmed result if the conversation is replaced", async () => {
  const { hook, session, mark, sent, reload } = await fixture()
  const waiting = Promise.withResolvers()
  const end = Promise.withResolvers()
  hook.respond = () => {
    waiting.resolve()
    return end.promise
  }
  const first = mark()
  await waiting.promise
  assert.deepEqual(await mark(), denied)
  session.createdAt = "changed"
  await reload()
  end.resolve(session)
  assert.deepEqual(await first, denied)
  assert.equal(sent.length, 1)
})
