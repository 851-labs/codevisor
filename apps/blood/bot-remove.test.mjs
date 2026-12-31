import assert from "node:assert/strict"
import { test } from "node:test"

import { archivedFern, deleteRequest, archivedAt } from "./bot-removal-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

async function sample(t, mode = "interactive", prepare = () => {}) {
  const server = await archivedFern(t)
  prepare(server)
  const client = await (process.platform === "win32"
    ? worktree(server.root, { live: mode === "interactive" })
    : managedClient(server.home, mode))
  t.after(() => client.close())
  const list = () => client.open("@bots")
  const read = () => client.open("bot:fern")
  await list()
  const page = await read()
  const remove = (fields = {}) =>
    client.botForm(
      "@bot-form:" +
        JSON.stringify({
          op: "remove",
          key: page.bot_delete,
          name: "Fern",
          id: "fern",
          archived: false,
          ...fields
        })
    )
  const writes = () => server.requests.filter((request) => !request.startsWith("GET "))
  return { ...server, client, read, list, page, remove, writes }
}

test("deleting an archived bot requires its own review and a bodyless DELETE, then verifies the list and retires the home", async (t) => {
  const s = await sample(t)
  assert.ok(s.page.bot_archive)
  assert.ok(s.page.bot_delete)
  assert.notEqual(s.page.bot_delete, s.page.bot_archive)
  assert.deepEqual(s.writes(), [])
  const result = await s.remove()
  assert.equal(result.ok, true)
  assert.equal(result.removed_bot, "fern")
  assert.equal(result.key, s.page.bot_delete)
  assert.equal(result.route, "@bot-form")
  assert.ok(result.bot_list)
  assert.deepEqual(result.bots, [])
  assert.deepEqual(s.bodies, [undefined])
  assert.deepEqual((await s.list()).bots, [])
  assert.equal((await s.remove()).ok, false)
  assert.deepEqual(s.writes(), [deleteRequest])
})

test("a restore review can never authorize deletion, nor can a stale or embellished button request", async (t) => {
  const s = await sample(t)
  for (const fields of [
    { key: s.page.bot_archive },
    { op: "archive" },
    { key: null },
    { archived: true },
    { archived: 0 },
    { id: "Fern" },
    { name: "ferN" },
    { name: "Other" },
    { scope: "*" }
  ]) {
    assert.equal((await s.remove(fields)).ok, false)
  }
  await s.list()
  assert.equal((await s.remove()).ok, false)
  assert.notEqual((await s.read()).bot_delete, s.page.bot_delete)
  assert.equal((await s.remove()).ok, false)
  assert.deepEqual(s.writes(), [])
})

test("read-only bot homes offer no permanent removal, including for an archived bot", async (t) => {
  const s = await sample(t, "read-only")
  assert.equal(s.page.bot_delete, undefined)
  if (s.client.botForm) assert.equal((await s.remove({ key: "unknown" })).ok, false)
  assert.deepEqual(s.writes(), [])
})

test("active, working and ambiguously owned archived bots do not offer permanent deletion", async (t) => {
  const s = await sample(t, "interactive", ({ bot }) => {
    bot.isArchived = false
    delete bot.archivedAt
  })
  assert.equal(s.page.bot_delete, undefined)
  s.bot.isArchived = true
  s.bot.archivedAt = archivedAt
  s.conversation.working = true
  await s.list()
  assert.equal((await s.read()).bot_delete, undefined)
  s.conversation.working = false
  s.project.locations[0].folderPath += "-different"
  assert.equal((await s.read()).bot_delete, undefined)
  assert.deepEqual(s.writes(), [])
})

for (const [name, change] of [
  [
    "archive timestamp",
    (s) => {
      s.bot.archivedAt = "2026-12-29T10:00:00.000Z"
    }
  ],
  [
    "bot name",
    (s) => {
      s.bot.name = "Spruce"
    }
  ],
  [
    "creation",
    (s) => {
      s.bot.createdAt = "2026-12-27T14:02:00.000Z"
    }
  ],
  [
    "worktrees",
    (s) => {
      s.bot.projects.push({
        projectId: "design",
        folderName: "design",
        path: s.path + "/design",
        branch: "design"
      })
    }
  ],
  [
    "session",
    (s) => {
      s.session.createdAt = "2026-12-27T14:02:00.000Z"
    }
  ],
  [
    "device",
    (s) => {
      s.bot.serverId = "other"
    }
  ],
  [
    "restore",
    (s) => {
      s.bot.isArchived = false
      delete s.bot.archivedAt
    }
  ],
  [
    "session starts",
    (s) => {
      s.session.sidebarState = "working"
    }
  ],
  [
    "new conversation",
    (s) => {
      s.navigation.sessions.push({ ...s.session, id: "other" })
    }
  ],
  [
    "root",
    (s) => {
      s.bot.rootPath += "-replacement"
    }
  ],
  ["bot goes away", (s) => s.erase()]
])
  test("stale bot removal cannot reach the server after a change to " + name, async (t) => {
    const s = await sample(t)
    assert.ok(s.page.bot_delete)
    change(s)
    assert.equal((await s.remove()).ok, false)
    assert.deepEqual(s.writes(), [])
  })

for (const [name, reply] of [
  ["unexpected success status", () => ({ status: 200, body: {} })],
  ["bot still present", () => ({ status: 204 })],
  [
    "partial cleanup",
    (s) => {
      s.pages.set("/v1/bots", [])
      return { status: 204 }
    }
  ],
  [
    "lost receipt",
    (s) => {
      s.erase()
      return { disconnect: true }
    }
  ]
])
  test("bot removal never retries after " + name, async (t) => {
    const s = await sample(t)
    s.routes[deleteRequest] = () => reply(s)
    const result = await s.remove()
    assert.equal(result.ok, false)
    assert.equal(result.reason, "unconfirmed")
    assert.equal((await s.remove()).ok, false)
    assert.deepEqual(s.writes(), [deleteRequest])
  })
