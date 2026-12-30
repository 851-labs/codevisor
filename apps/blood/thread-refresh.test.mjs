import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { idleTarget } from "./idle-chat.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { threadSetup } from "./thread-refresh-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

async function openHome(t, mode = "interactive") {
  const f = threadSetup()
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes: f.routes })
  f.register(server.pages)
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = client.open
  await open("@bots")
  await open("bot:fern")
  async function poll() {
    const signal = AbortSignal.timeout(10000)
    for (;;) {
      const reply = await open(f.probe)
      if (!reply.waiting) return reply
      assert.deepEqual(reply, { route: f.probe, ok: true, waiting: true })
      await setImmediate(undefined, { signal })
    }
  }
  return { ...f, open, poll, requests: server.requests }
}

for (const mode of ["interactive", "read-only"]) {
  test(
    mode + " threads check only the latest sequence and merge new messages with paged history",
    async (t) => {
      const f = await openHome(t, mode)
      await assert.rejects(f.open(f.probe), /Unknown/)
      const latest = await f.open(f.route)
      assert.equal(latest.cursor, 4)
      assert.equal(latest.before, "3")
      const through = (cursor) => ({ route: f.probe, ok: true, through: cursor })
      assert.deepEqual(await f.poll(), through(4))
      const first = await f.open(f.route + ":3")
      assert.equal(first.lines.length, 4)
      const start = f.requests.length
      f.append("Great. The sidebar is ready.")
      assert.deepEqual(await f.poll(), through(5))
      assert.deepEqual(
        f.requests.slice(start).filter((q) => q.includes("threads/")),
        [f.path + "1"]
      )
      for (let i = 0; i < 2; i++) {
        const fresh = await f.open(f.route)
        assert.equal(fresh.cursor, 5)
        assert.equal(fresh.before, "")
        assert.equal(fresh.bot_scope, latest.bot_scope)
        assert.deepEqual(
          fresh.lines.map((row) => row.text),
          f.messages.map((row) => row.text)
        )
        assert.equal(fresh.lines.filter((row) => row.stamp).length, 1)
        assert.equal(fresh.ticket, undefined)
      }
      assert.ok(f.requests.every((line) => line.startsWith("GET ")))
      await f.open("bot:fern")
      await assert.rejects(f.open(f.probe), /Unknown/)
    }
  )
}

test("thread refresh retains the previous boundary for paging while new messages arrive", async (t) => {
  const f = await openHome(t)
  await f.open(f.route)
  f.append("One more")
  const latest = await f.open(f.route)
  assert.equal(latest.before, "3")
  const earlier = await f.open(f.route + ":3")
  assert.equal(earlier.cursor, 5)
  assert.equal(earlier.lines.length, 5)
  await assert.rejects(f.open(f.route + ":3"), /Stale/)
})

test("thread refresh never bridges a gap and still offers the correct earlier page", async (t) => {
  const f = await openHome(t)
  await f.open(f.route)
  for (let i = 0; i < 3; i++) f.append("Another")
  const later = await f.open(f.route)
  assert.equal(later.before, "6")
  assert.deepEqual(
    later.lines.map((row) => row.message),
    ["note-6", "note-7"]
  )
})

for (const [name, mutate] of [
  ["participants", (f) => (f.participants[1].agentId = "replacement")],
  ["message", (f) => (f.messages[3].text = "rewritten")],
  ["author", (f) => (f.messages[3].from = f.participants[0])],
  ["sequence", (f) => f.messages.pop()],
  [
    "reused ID",
    (f) => {
      f.append("Another")
      f.messages.at(-1).id = f.messages[0].id
    }
  ]
])
  test("thread refresh rejects changed " + name + " and keeps the previous page", async (t) => {
    const f = await openHome(t)
    await f.open(f.route)
    await f.open(f.route + ":3")
    mutate(f)
    await assert.rejects(f.open(f.route), /thread/i)
    assert.ok(f.requests.every((line) => line.startsWith("GET ")))
  })

test("thread probes do not accept stale messages, foreign senders, additional messages or malformed routes", async (t) => {
  const f = await openHome(t)
  await f.open(f.route)
  for (const suffix of [":12", ":other", "?query", "/more"])
    assert.equal(idleTarget(f.probe + suffix), undefined)
  for (const messages of [
    [f.messages[2]],
    f.messages.slice(2),
    [{ ...f.messages[3], from: { ...f.participants[0], botId: "other" } }]
  ]) {
    f.routes[f.path + "1"] = () => ({ status: 200, body: { messages, hasMore: true } })
    assert.deepEqual(await f.poll(), { route: f.probe, ok: false })
  }
})
