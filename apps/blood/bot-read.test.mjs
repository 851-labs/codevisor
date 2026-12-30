import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { botDirectory } from "./bots.mjs"

const route = "@bot-read"
const denied = { route, ok: false }
const sample = async (enabled = true) => {
  const { bot, session, conversation, register, context } = botSetup()
  const pages = new Map([["/v1/navigation", { projects: [], workspaces: [], sessions: [] }]])
  register(pages)
  Object.assign(session, {
    origin: "codevisor",
    latestAttentionSequence: 3,
    lastSeenAttentionSequence: 2,
    unreadCount: 1,
    sidebarState: "unread",
    hasUnreadError: false,
    actionRequired: false,
    latestBotMessage: { text: "Hello", attachmentNames: [] }
  })
  const sent = []
  const hooks = {}
  async function get(path) {
    if (path.endsWith("/transcript?limit=32")) return structuredClone(context)
    if (path.endsWith("/conversation?limit=32")) hooks.onConversation?.()
    return structuredClone(pages.get("/v1/" + path.split("?")[0]))
  }
  async function post(path, body) {
    sent.push({ path, body })
    Object.assign(session, {
      lastSeenAttentionSequence: body.throughSequence,
      sidebarState: "idle",
      unreadCount: 0
    })
    hooks.onPost?.()
    return structuredClone(session)
  }
  const directory = botDirectory(
    { kind: "local", id: "local", machineId: "test" },
    get,
    undefined,
    enabled ? post : undefined
  )
  const open = () => directory.conversation(bot.id)
  const confirm = (page) => directory.read(route + ":" + page.bot_read)
  await directory.load()
  return { bot, session, conversation, sent, hooks, open, confirm, directory }
}

test("read through the reviewed incoming bot message once and keep later user text intact", async () => {
  const { open, confirm, sent, conversation, session } = await sample()
  conversation.messages.push({
    ...conversation.messages[0],
    id: "outgoing",
    sequence: 2,
    sender: "user",
    text: "Thank you"
  })
  const page = await open()
  assert.equal(page.read_sequence, 3)
  assert.ok(page.bot_read)
  assert.equal(page.lines.at(-1).text, "Thank you")
  assert.deepEqual(sent, [])
  assert.deepEqual(await confirm(page), { route, ok: true, key: page.bot_read })
  assert.deepEqual(await confirm(page), denied)
  assert.deepEqual(sent, [{ path: "sessions/fern-session/read", body: { throughSequence: 3 } }])
  assert.equal(session.lastSeenAttentionSequence, 3)
  assert.equal((await open()).bot_read, undefined)
})

test("unread notices use the server's Unicode preview length and attachment names", async () => {
  const { open, session, conversation } = await sample()
  const text = "🌱".repeat(280)
  const message = conversation.messages[0]
  message.sender = "notice"
  message.text = text + " Done"
  session.latestBotMessage.text = text
  assert.ok((await open()).bot_read)
  session.latestBotMessage.attachmentNames = ["private.txt"]
  assert.equal((await open()).bot_read, undefined)
})

test("bot read receipts are absent when the caller did not explicitly enable them", async () => {
  const { open, directory, sent } = await sample(false)
  const page = await open()
  assert.equal(page.bot_read, undefined)
  assert.equal(page.read_sequence, undefined)
  assert.equal(directory.read, undefined)
  assert.deepEqual(sent, [])
})

test("bot read receipts cannot be replayed after a navigation or conversation refresh", async () => {
  const { open, confirm, directory, sent } = await sample()
  const first = await open()
  const second = await open()
  assert.notEqual(first.bot_read, second.bot_read)
  assert.deepEqual(await confirm(first), denied)
  assert.deepEqual(await directory.read(route + ":" + second.bot_read + ":more"), denied)
  await directory.load()
  assert.deepEqual(await confirm(second), denied)
  assert.deepEqual(sent, [])
})

test("bot read receipts do not cover a new arrival between the navigation snapshots", async () => {
  const { open, hooks, session } = await sample()
  hooks.onConversation = () => {
    session.latestAttentionSequence++
  }
  assert.equal((await open()).bot_read, undefined)
})

for (const [reason, change] of [
  [
    "replaced conversation",
    ({ session }) => {
      session.createdAt = "replacement"
    }
  ],
  [
    "changed ownership",
    ({ bot }) => {
      bot.serverId = "other"
    }
  ],
  [
    "archived bot",
    ({ bot }) => {
      bot.isArchived = true
    }
  ],
  [
    "attention advanced",
    ({ session }) => {
      session.latestAttentionSequence++
    }
  ],
  [
    "read elsewhere",
    ({ session }) => {
      session.lastSeenAttentionSequence = 3
      session.unreadCount = 0
    }
  ],
  [
    "changed preview",
    ({ session }) => {
      session.latestBotMessage.text = "another"
    }
  ],
  [
    "action required",
    ({ session }) => {
      session.actionRequired = true
    }
  ],
  [
    "failed",
    ({ session }) => {
      session.hasUnreadError = true
    }
  ],
  [
    "private",
    ({ session }) => {
      session.metadata = { private: true }
    }
  ],
  [
    "awaiting approval",
    ({ session }) => {
      session.pendingPlanApproval = true
    }
  ],
  [
    "detached",
    ({ session }) => {
      session.isDetached = true
    }
  ]
])
  test("do not write a bot read receipt after " + reason, async () => {
    const fixture = await sample()
    const page = await fixture.open()
    assert.ok(page.bot_read)
    change(fixture)
    assert.deepEqual(await fixture.confirm(page), denied)
    assert.deepEqual(fixture.sent, [])
  })

test("unfinished, incomplete or clipped bot history never issues a receipt", async () => {
  const { open, session, conversation } = await sample()
  conversation.working = true
  assert.equal((await open()).bot_read, undefined)
  conversation.working = false
  session.unreadCount = 2
  assert.equal((await open()).bot_read, undefined)
  session.unreadCount = 1
  conversation.messages[0].text = "a".repeat(9000)
  session.latestBotMessage.text = "a".repeat(280)
  assert.equal((await open()).bot_read, undefined)
})

for (const reason of ["lost", "stale", "foreign"])
  test("ignore " + reason + " bot read confirmation without retrying", async () => {
    const { open, confirm, session, hooks, sent } = await sample()
    const page = await open()
    hooks.onPost = () => {
      if (reason === "lost") throw new Error("disconnected")
      if (reason === "stale") session.latestAttentionSequence++
      if (reason === "foreign") session.workspaceId = "other"
    }
    assert.deepEqual(await confirm(page), denied)
    assert.deepEqual(await confirm(page), denied)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].body.throughSequence, 3)
  })
