import assert from "node:assert/strict"
import { test } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"
import { pipe } from "./settings-transport-fixture.mjs"

const managed = { skip: process.platform === "win32" }
const session = "bot:fern"
const route = "@bot-dismiss"
const denied = { route, ok: false }
const artwork = {
  aliases: { fileNames: {}, fileExtensions: {} },
  icons: {},
  harnesses: [],
  artwork: []
}

function command(input) {
  return route + ":" + JSON.stringify(input)
}

async function reader(t, mode) {
  const setup = botSetup()
  const server = await managedServer(t, { routes: setup.routes })
  setup.register(server.pages)
  await registerSession(setup, server.pages, server.root)
  const client = await localSession(server.home, mode, artwork)
  t.after(() => client.callbacks.close())
  const request = await pipe(t, client.open, client.callbacks)
  await request("@bots")
  const home = await request(session)
  assert.ok(home.ok && home.bot_scope)
  const input = { session, scope: home.bot_scope, ticket: home.ticket }
  const prompt = "/v1/sessions/" + setup.session.id + "/prompt"
  setup.routes["POST " + prompt] = () => ({ disconnect: true })
  return { request, input, home, prompt, requests: server.requests, callbacks: client.callbacks }
}

test("only an exact bot dismissal reaches the callback and preserves reader framing", async (t) => {
  const input = { session, scope: "editor", ticket: "offer" }
  const calls = []
  const request = await pipe(t, assert.fail, {
    dismissBot(...args) {
      calls.push(args)
      return true
    }
  })
  const line = command(input)
  for (const invalid of [
    route + ":{",
    command(null),
    command([input]),
    command({ ...input, extra: true }),
    command({ ...input, scope: undefined }),
    command({ ...input, scope: "" }),
    command({ ...input, scope: ["editor"] }),
    command({ ...input, scope: "x".repeat(129) }),
    command({ ...input, ticket: "bad/ticket" }),
    command({ ...input, ticket: 42 }),
    command({ ...input, session: "fern" }),
    command({ ...input, session: "bot:" }),
    command({ ...input, session: "bot:fern:other" }),
    line.replace("{", '{"scope":"foreign",'),
    line.padEnd(1025)
  ]) {
    assert.deepEqual(await request(invalid), denied)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await request(line.padEnd(1024)), { route, ticket: input.ticket, ok: true })
  assert.deepEqual(calls, [[session, input.ticket, input.scope]])
})

test("the reader acknowledges only explicit dismissal success", async (t) => {
  const request = await pipe(t, assert.fail, {
    async dismissBot(_session, ticket) {
      if (ticket === "error") throw new Error("Local dismissal failed")
      return { ok: true }
    }
  })
  for (const ticket of ["error", "unexpected"])
    assert.deepEqual(await request(command({ session, scope: "editor", ticket })), denied)
})

test(
  "managed dismissal retires only the matching offer without any server request",
  managed,
  async (t) => {
    const { request, input, home, requests } = await reader(t, "interactive")
    const { ticket } = input
    const before = requests.length
    for (const change of [{ scope: "other" }, { session: "bot:other" }, { ticket: "stale" }]) {
      assert.deepEqual(await request(command({ ...input, ...change })), denied)
    }
    assert.deepEqual(await request(command(input)), { route, ticket, ok: true })
    assert.deepEqual(await request(command(input)), denied)
    assert.equal(requests.length, before)
    const next = await request(session)
    assert.equal(next.ticket, home.bot_slots[1])
    assert.ok(!next.bot_slots.includes(ticket))
  }
)

test(
  "managed dismissal rejects a working send and retires a lost receipt before retry",
  managed,
  async (t) => {
    const { request, input, prompt, requests, callbacks } = await reader(t, "interactive")
    const { ticket } = input
    const send = { session, ticket, text: "Review", retry: false }
    const entered = Promise.withResolvers()
    const release = Promise.withResolvers()
    const transport = globalThis.fetch
    t.mock.method(globalThis, "fetch", async (url, options) => {
      if (new URL(url).pathname === prompt) {
        entered.resolve()
        await release.promise
      }
      return transport(url, options)
    })
    const sending = callbacks.submit(send)
    try {
      assert.equal(await Promise.race([entered.promise, sending]), undefined)
      const before = requests.length
      assert.deepEqual(await request(command(input)), denied)
      assert.equal(requests.length, before)
    } finally {
      release.resolve()
    }
    assert.equal(await sending, "unknown")
    const before = requests.length
    assert.deepEqual(await request(command(input)), { route, ticket, ok: true })
    const retry = await request("@send:" + JSON.stringify({ ...send, retry: true }))
    assert.equal(retry.delivery, "blocked")
    assert.equal(requests.length, before)
  }
)

test("managed browsing exposes no dismissal callback", managed, async (t) => {
  const { request, input, requests, callbacks } = await reader(t, "read-only")
  const before = requests.length
  assert.equal(callbacks.dismissBot, undefined)
  assert.deepEqual(await request(command({ ...input, ticket: "offer" })), denied)
  assert.equal(requests.length, before)
})
