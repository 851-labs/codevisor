import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { test } from "node:test"

import { chat } from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { fixture, writes } from "./launch-fixture.mjs"

test("a confirmed opening polls until navigation identifies the connected agent", async (t) => {
  const f = await completedOpening(t)
  const confirmed = f.choice.ticket
  const waiting = { confirmed, ticket: undefined, following: true }
  assert.deepEqual(await read(f), waiting)
  assert.deepEqual(await read(f), waiting)
  assert.equal(f.nav.sessions[0].agentSessionId, "")

  const session = f.route.id
  const retry = { session, ticket: confirmed, text: f.choice.text, retry: true }
  assert.equal(await f.delivery.submit(retry), "blocked")

  connectNavigation(f)
  const ready = await read(f)
  assert.equal(ready.confirmed, confirmed)
  assert.equal(ready.following, false)
  assert.ok(ready.ticket)
  assert.notEqual(ready.ticket, confirmed)

  const next = { session, ticket: ready.ticket, text: "Continue", retry: false }
  assert.equal(await f.delivery.submit(next), "accepted")
  const prompt = "sessions/" + session + "/prompt"
  assert.deepEqual(writes(f), ["workspaces", prompt, prompt])
  assert.equal(f.log.at(-1).body.messageId, ready.ticket)
})

test("a follow-up rejects stale detail and an agent change before Send", async (t) => {
  const f = await completedOpening(t)
  assert.equal((await read(f)).following, true)
  connectNavigation(f)

  const older = { ...f.page, eventCursor: f.page.eventCursor - 1 }
  assert.deepEqual(await read({ ...f, page: older }), {
    confirmed: undefined,
    ticket: undefined,
    following: true
  })

  const { ticket } = await read(f)
  assert.ok(ticket)
  f.page.session.agentSessionId = "another-agent"
  connectNavigation(f)
  const next = { session: f.route.id, ticket, text: "Continue", retry: false }
  assert.equal(await f.delivery.submit(next), "blocked")
  assert.deepEqual(writes(f), ["workspaces", "sessions/" + f.route.id + "/prompt"])
})

test("an agent-attributed echo cannot confirm the opening or start a follow-up", async (t) => {
  const f = await completedOpening(t)
  f.page.items[0].sentByAgentId = "foreign-agent"
  const blocked = { confirmed: undefined, ticket: undefined, following: false }
  assert.deepEqual(await read(f), blocked)
  connectNavigation(f)
  assert.deepEqual(await read(f), blocked)
})

for (const [conflict, change] of [
  ["another connected agent", (summary) => Object.assign(summary, { agentSessionId: "other" })],
  ["a missing agent field", (summary) => delete summary.agentSessionId],
  ["a deferred chat", (_, session) => Object.assign(session, { agentSessionId: "" })],
  ["a malformed agent", (_, session) => Object.assign(session, { agentSessionId: "bad/id" })],
  ["a different account", (summary) => Object.assign(summary, { harnessAccountId: "other" })],
  ["a different harness", (summary) => Object.assign(summary, { harnessId: "claude-code" })],
  ["a foreign checkout", (_, session) => Object.assign(session, { checkoutId: "other" })],
  ["a shared agent", (_, session, nav) => nav.sessions.push({ ...session, id: "other" })]
]) {
  test("idle delivery does not treat " + conflict + " as navigation lag", async () => {
    const root = realpathSync.native(import.meta.dirname)
    const { expected: route, navigation: nav, detail: page } = chat(root)
    const [summary] = nav.sessions
    summary.agentSessionId = ""
    change(summary, page.session, nav)

    const result = await read({ delivery: new Delivery({}), route, nav, page })
    assert.equal(result.ticket, undefined)
    assert.equal(result.following, false)
  })
}

async function completedOpening(t) {
  const f = fixture(t, undefined, { harness: "codex" })
  const reply = await f.start()
  assert.equal(reply.delivery, "accepted")
  const route = f.routes.get(reply.workspace.home.id)

  const { detail } = chat(f.path)
  const { messageId, text } = f.log.at(-1).body
  const { configOptions } = f.models.harnesses[0]
  f.page.session = { ...f.session, agentSessionId: detail.session.agentSessionId }
  f.page.items = detail.items.map((item) => ({ ...item, sessionId: route.id }))
  f.page.conversation = detail.conversation
  Object.assign(f.page.items[0], { messageId, text })
  f.page.conversation[0].text = text
  f.page.stateUpdates = [{ sessionUpdate: "config_option_update", configOptions }]
  f.page.eventCursor++
  return { ...f, route, delivery: f.live.delivery }
}

function connectNavigation({ nav, page }) {
  nav.sessions[0].agentSessionId = page.session.agentSessionId
  nav.eventCursor++
}

async function read({ delivery, route, nav, page }) {
  const confirmed = await delivery.reconcile(route, page)
  const ticket = delivery.offer(route, nav, page)
  const following = delivery.following(route, nav, page)
  return { confirmed, ticket, following }
}
