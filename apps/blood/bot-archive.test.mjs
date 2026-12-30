import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const patch = "PATCH /v1/bots/fern"
const timestamp = "2026-12-28T10:00:00.000Z"

async function sample(t, mode = "interactive") {
  const { bot, register, routes, session, conversation } = botSetup()
  const edits = []
  routes[patch] = (request) => {
    edits.push(request)
    bot.isArchived = request.isArchived
    if (request.isArchived) bot.archivedAt = timestamp
    else delete bot.archivedAt
    return { status: 200, body: bot }
  }
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  register(server.pages)
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const list = () => client.open("@bots")
  const read = () => client.open("bot:fern")
  await list()
  const home = await read()
  const confirm = (fields = {}) =>
    client.botForm(
      "@bot-form:" +
        JSON.stringify({
          op: "archive",
          id: "fern",
          name: "Fern",
          archived: true,
          key: home.bot_archive,
          ...fields
        })
    )
  return { ...server, bot, client, session, conversation, routes, edits, list, read, home, confirm }
}

test("the selected bot can be archived then unarchived without touching conversation history", async (t) => {
  const { read, home, confirm, edits } = await sample(t)
  assert.ok(home.bot_archive && home.bot_scope)
  assert.equal((await read()).bot_archive, home.bot_archive)
  assert.deepEqual(edits, [])
  const reply = await confirm()
  assert.equal(reply.ok, true)
  assert.equal(reply.archived, true)
  assert.equal(reply.key, home.bot_archive)
  assert.equal(reply.selected_bot, "fern")
  assert.equal(reply.bots[0].archived, true)
  assert.equal(reply.bots[0].section, "archived")
  const archived = await read()
  assert.equal(archived.bot_scope, undefined)
  assert.equal(archived.ticket, undefined)
  assert.deepEqual(archived.lines, home.lines)
  assert.ok(archived.bot_archive && archived.bot_archive !== home.bot_archive)
  assert.equal((await confirm({ archived: false })).ok, false)
  const result = await confirm({ key: archived.bot_archive, archived: false })
  assert.equal(result.ok, true)
  assert.equal(result.archived, false)
  assert.equal(result.bots[0].archived, undefined)
  const restored = await read()
  assert.ok(restored.bot_scope && restored.bot_scope !== home.bot_scope)
  assert.deepEqual(restored.lines, home.lines)
  assert.equal((await confirm()).ok, false)
  assert.deepEqual(edits, [{ isArchived: true }, { isArchived: false }])
})

test("a read-only conversation provides no archive or restore action", async (t) => {
  const { home, client, requests, confirm } = await sample(t, "read-only")
  assert.equal(home.bot_archive, undefined)
  if (client.botForm) assert.equal((await confirm({ key: "invented" })).ok, false)
  assert.ok(requests.every((request) => request.startsWith("GET ")))
})

test("archive accepts only an exact review of the current bot and state", async (t) => {
  const { confirm, requests, home, read, list } = await sample(t)
  for (const fields of [
    { key: home.bot_scope },
    { key: null },
    { name: "Ferns" },
    { id: "fern-session" },
    { archived: false },
    { archived: 1 },
    { archived: undefined },
    { mascot: null }
  ])
    assert.equal((await confirm(fields)).ok, false)
  await list()
  assert.equal((await confirm()).ok, false)
  assert.notEqual((await read()).bot_archive, home.bot_archive)
  assert.equal((await confirm()).ok, false)
  assert.ok(requests.every((request) => request.startsWith("GET ")))
})

for (const [name, mutate] of [
  [
    "renamed bot",
    ({ bot }) => {
      bot.name = "Fennel"
    }
  ],
  [
    "new owner",
    ({ bot }) => {
      bot.serverId = "remote"
    }
  ],
  [
    "replaced session",
    ({ session }) => {
      session.createdAt = timestamp
    }
  ],
  [
    "replaced bot",
    ({ bot }) => {
      bot.createdAt = timestamp
    }
  ],
  [
    "archived elsewhere",
    ({ bot }) => {
      bot.isArchived = true
      bot.archivedAt = timestamp
    }
  ]
])
  test("archive revalidates before writing after a " + name, async (t) => {
    const fixture = await sample(t)
    mutate(fixture)
    assert.equal((await fixture.confirm()).ok, false)
    assert.deepEqual(fixture.edits, [])
  })

for (const [name, alter] of [
  ["lost receipt", () => ({ status: 500, body: {} })],
  ["foreign receipt", (row) => ({ status: 200, body: { ...row, id: "other" } })],
  ["wrong archive time", (row) => ({ status: 200, body: { ...row, archivedAt: "other" } })],
  ["missing timestamp", (row) => ({ status: 200, body: { ...row, archivedAt: undefined } })],
  [
    "replaced roster",
    (row) => {
      const response = structuredClone(row)
      row.name = "Other"
      return { status: 200, body: response }
    }
  ]
])
  test(
    "archive reports an unconfirmed change without repeating writes after a " + name,
    async (t) => {
      const { routes, confirm, edits } = await sample(t)
      const apply = routes[patch]
      routes[patch] = (request) => alter(apply(request).body)
      const result = await confirm()
      assert.equal(result.ok, false)
      assert.equal(result.reason, "unconfirmed")
      assert.equal(result.bots, undefined)
      assert.equal((await confirm()).ok, false)
      assert.deepEqual(edits, [{ isArchived: true }])
    }
  )
