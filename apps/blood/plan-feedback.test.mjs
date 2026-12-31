import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { changeMode, implement, keepPlan, planServer } from "./plan-review-fixture.mjs"
import { planReply } from "./plan-review.mjs"
import { managedClient } from "./worktree.mjs"

async function review(t) {
  const server = await planServer(t)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const { proposal } = await client.open(sessionId)
  assert.ok(proposal.ticket)
  function send(action, value, note, extra = {}) {
    const body = { session: sessionId, ticket: proposal.ticket, action, value, note, ...extra }
    return planReply("@plan:" + JSON.stringify(body), client.plan)
  }
  return { ...server, send, mutations: () => server.requests.filter((r) => !r.startsWith("GET ")) }
}

test("requesting plan changes sends the trimmed feedback once without switching modes", async (t) => {
  const f = await review(t)
  const feedback = "Please separate the tests.\nKeep the old client working."
  const result = await f.send("keep", "", "  " + feedback + " \t")
  assert.equal(result.ok, true)
  assert.equal(result.confirmed, f.prompts[0].messageId)
  assert.equal(f.prompts[0].text, feedback)
  assert.equal(f.detail.stateUpdates[1].currentModeId, "plan")
  assert.equal((await f.send("keep", "", feedback)).ok, false)
  assert.deepEqual(f.mutations(), [keepPlan, implement])
})

test("implementation feedback follows the fixed prompt after the confirmed mode change", async (t) => {
  const f = await review(t)
  const { agent_modes: modes } = await f.send("inspect", "")
  const note = "Keep the header. 🌅"
  const result = await f.send(modes.token, "agent", "  " + note + "\n")
  assert.equal(result.ok, true)
  assert.equal(result.confirmed, f.prompts[0].messageId)
  assert.equal(f.prompts[0].text, "Implement the plan.\n\n" + note)
  assert.deepEqual(f.mutations(), [keepPlan, changeMode, implement])
})

test("invalid plan feedback cannot clear approval or be smuggled into inspection", async (t) => {
  const f = await review(t)
  for (const note of [
    "",
    "  ",
    "💛".repeat(1024) + "x",
    "#\u0000",
    "\ud800",
    4,
    null,
    {},
    ["ok"],
    "<codevisor-quote>",
    "/compact"
  ]) {
    const result = await f.send("keep", "", note)
    assert.equal(result.ok, false)
  }
  assert.equal((await f.send("inspect", "", "ok")).ok, false)
  assert.equal((await f.send("keep", "", "ok", { extra: true })).ok, false)
  assert.deepEqual(f.mutations(), [])
  const note = "🌅".repeat(1024)
  assert.equal((await f.send("keep", "", note)).ok, true)
  assert.equal(f.prompts[0].text, note)
})

test("stale feedback never changes modes or dismisses a replacement proposal", async (t) => {
  const f = await review(t)
  f.item.revision++
  const reply = await f.send("keep", "", "Split the last phase.")
  assert.equal(reply.ok, false)
  assert.deepEqual(f.mutations(), [])
})

test("a lost plan feedback response never triggers another delivery", async (t) => {
  const f = await review(t)
  f.routes[implement] = () => ({ disconnect: true })
  const send = () => f.send("keep", "", "Change step one.")
  assert.equal((await send()).ok, false)
  assert.equal((await send()).ok, false)
  assert.deepEqual(f.mutations(), [keepPlan, implement])
})
