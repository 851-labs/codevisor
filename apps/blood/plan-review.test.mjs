import assert from "node:assert/strict"
import { test } from "node:test"

import { mirrorTranscript, sessionId, setSession } from "./delivery-fixture.mjs"
import { connection, liveAgent } from "./mode-runtime-fixture.mjs"
import { changeMode, implement, keepPlan, planServer } from "./plan-review-fixture.mjs"
import { planReply } from "./plan-review.mjs"
import { managedClient } from "./worktree.mjs"

async function open(t, { mode = "interactive", prepare, document } = {}) {
  const f = await planServer(t, document)
  prepare?.(f)
  const client = await managedClient(f.home, mode)
  t.after(() => client.close())
  const refresh = () => client.open(sessionId)
  const page = await refresh()
  const ticket = page.proposal?.ticket
  const send = (action, value = "") =>
    planReply("@plan:" + JSON.stringify({ ticket, session: sessionId, action, value }), client.plan)
  const inspect = async () => (await send("inspect")).agent_modes
  const mutations = () => f.requests.filter((req) => !req.startsWith("GET "))
  return { ...f, refresh, send, ticket, page, inspect, mutations, client }
}

test("a completed Codex plan without final text offers only a review until explicitly resolved", async (t) => {
  const f = await open(t)
  assert.ok(f.ticket)
  assert.equal(f.page.proposal.document, f.item.planDocument)
  assert.equal(f.page.ticket, undefined)
  assert.equal(f.page.queue_ticket, undefined)
  assert.ok(!JSON.stringify(f.page).includes("private-account"))
  assert.deepEqual(f.mutations(), [])
  assert.ok(!f.requests.some((path) => path.includes("capabilities")))
  assert.equal((await f.send("keep")).ok, true)
  assert.deepEqual(f.mutations(), [keepPlan])
  assert.deepEqual(f.writes, [undefined])
  assert.equal((await f.send("keep")).ok, false)
  const after = await f.refresh()
  assert.ok(after.ticket)
  assert.ok(after.lines.at(-1).text.includes(f.item.planDocument))
  assert.equal(after.question_status, undefined)
  assert.equal(after.config.agent_mode, "plan")
})

test("read-only windows can review public text without mode or action tickets", async (t) => {
  const f = await open(t, { mode: "read-only" })
  assert.equal(f.page.proposal.document, f.item.planDocument)
  assert.equal(f.ticket, undefined)
  assert.equal(f.client.plan, undefined)
  assert.deepEqual(f.mutations(), [])
})

for (const mode of ["agent", "agent-full-access"]) {
  test(
    "an explicitly confirmed " + mode + " implementation clears, switches, and sends once",
    async (t) => {
      const f = await open(t)
      const modes = await f.inspect()
      assert.deepEqual(
        modes.options.map((row) => row.id),
        ["agent", "agent-full-access"]
      )
      const page = await f.refresh()
      assert.deepEqual(page.proposal.modes, modes)
      assert.deepEqual(f.mutations(), [])
      const done = await f.send(modes.token, mode)
      assert.equal(done.ok, true, JSON.stringify(done))
      assert.equal((await f.send(modes.token, mode)).ok, false)
      assert.deepEqual(f.mutations(), [keepPlan, changeMode, implement])
      assert.equal(f.writes[1].modeId, mode)
      assert.equal(done.confirmed, f.prompts[0].messageId)
      assert.deepEqual(
        f.prompts.map((row) => row.text),
        ["Implement the plan."]
      )
    }
  )
}

for (const [name, prepare] of [
  ["unmatched session", (f) => (f.detail.session.pendingPlanApproval = false)],
  ["newer messages", (f) => (f.detail.hasNewer = true)],
  ["hidden plan", (f) => (f.item.metadata = { private: true })],
  ["stale mirror", (f) => (f.detail.conversation.at(-1).text = "something else")],
  ["wrong resource", (f) => (f.item.planResource.itemId = "another")],
  ["oversized document", (f) => (f.item.planResource.fields[0].sizeBytes += 2)],
  ["hidden field", (f) => (f.item.planResource.fields[0]._meta = { hidden: true })],
  ["wrong mode", (f) => (f.detail.stateUpdates[1].currentModeId = "agent")],
  ["other approval", (f) => setSession(f, { actionRequiredKind: "approval" })],
  ["wrong harness", (f) => setSession(f, { harnessId: "claude-code" })],
  ["pending prompt", (f) => f.detail.promptQueue.push({ id: "prompt" })],
  ["concurrent tool", (f) => (f.detail.backgroundTasks = [{ status: "running" }])],
  ["cancelled plan", (f) => (f.item.stopReason = "cancelled")],
  ["setup", (f) => (f.detail.setupActivities = [{ kind: "project.setup", state: "pending" }])]
]) {
  test(name + " cannot expose a proposal or allow a post", async (t) => {
    const f = await open(t, { prepare })
    assert.equal(f.page.proposal, undefined)
    assert.equal(f.page.ticket, undefined)
    assert.equal((await f.send("keep")).ok, false)
    assert.deepEqual(f.mutations(), [])
  })
}

test("plans with private markup or incomplete link targets stay hidden", async (t) => {
  for (const suffix of [
    "<codevisor-secret>secret</codevisor-secret>",
    " [Guide](<a)secret.md",
    "\u202e secret"
  ]) {
    const f = await open(t, { document: "Do the work." + suffix })
    assert.equal(f.page.proposal, undefined)
    assert.ok(!JSON.stringify(f.page).includes("secret"))
  }
})

test("a separate permission review must still match the user's selection", async (t) => {
  const f = await open(t)
  assert.equal((await f.send("build", "agent")).ok, false)
  const first = await f.inspect()
  const choices = await f.inspect()
  assert.notEqual(first.token, choices.token)
  for (const [token, mode] of [
    [first.token, "agent"],
    [choices.token, "read-only"],
    [choices.token, "plan"],
    ["keep", "agent"]
  ]) {
    assert.equal((await f.send(token, mode)).ok, false)
  }
  f.provider.modes.availableModes[2].description = "Changed permissions"
  assert.equal((await f.send(choices.token, "agent")).reason, "changed")
  assert.deepEqual(f.mutations(), [])
})

for (const [field, mutate] of [
  ["ownership", (f) => setSession(f, { harnessAccountId: "second" })],
  ["active account", (f) => (f.provider.harness.auth.activeAccountId = "other")],
  ["reviewed plan", (f) => (f.item.planDocument = f.item.planDocument.replace("Layout", "Update"))],
  ["turn", (f) => (f.item.turnId = "next")],
  ["agent", (f) => setSession(f, { agentSessionId: "another" })],
  ["revision", (f) => f.item.revision++],
  ["cursor", (f) => f.detail.eventCursor++],
  ["state", (f) => setSession(f, { actionRequired: false })],
  ["queue", (f) => f.pages.get("/v1/sessions/" + sessionId + "/queue").push({ id: "later" })]
]) {
  test(
    "changing " + field + " invalidates a reviewed implementation before any write",
    async (t) => {
      const f = await open(t)
      const choice = await f.inspect()
      mutate(f)
      assert.equal((await f.send(choice.token, "agent")).ok, false)
      assert.deepEqual(f.mutations(), [])
    }
  )
}

for (const [name, endpoint, change] of [
  ["lost approval response", keepPlan, (_, result) => (result.disconnect = true)],
  ["approval not cleared", keepPlan, (f) => (f.detail.pendingPlanApproval = true)],
  ["changed transcript after clear", keepPlan, (f) => f.item.revision++],
  ["lost mode response", changeMode, (_, result) => (result.disconnect = true)],
  ["mode mismatch", changeMode, (_, result) => (result.body.modeId = "other")],
  [
    "plan replaced",
    changeMode,
    (f) => (f.item.planDocument = f.item.planDocument.replace("Layout", "Update"))
  ],
  ["mode not persisted", changeMode, (f) => (f.detail.stateUpdates[1].currentModeId = "plan")],
  [
    "unrelated configuration",
    changeMode,
    (f) => (f.detail.stateUpdates[0].configOptions[0].name = "another model")
  ]
]) {
  test(name + " stops before the prompt without a retry", async (t) => {
    const f = await open(t)
    const choices = await f.inspect()
    const prior = f.routes[endpoint]
    f.routes[endpoint] = (body) => {
      const result = prior(body)
      change(f, result)
      return result
    }
    const apply = () => f.send(choices.token, "agent")
    assert.equal((await apply()).ok, false)
    assert.equal((await apply()).ok, false)
    assert.deepEqual(f.mutations(), endpoint === keepPlan ? [keepPlan] : [keepPlan, changeMode])
  })
}

test("a lost prompt receipt cannot replay the implementation", async (t) => {
  const f = await open(t)
  const modes = await f.inspect()
  f.routes[implement] = () => ({ disconnect: true })
  assert.equal((await f.send(modes.token, "agent")).reason, "unknown")
  assert.equal((await f.send(modes.token, "agent")).ok, false)
  assert.deepEqual(f.mutations(), [keepPlan, changeMode, implement])
})

test("approval can accompany a separate public answer", async (t) => {
  const f = await open(t, {
    prepare: ({ detail, item }) => {
      item.text = "Here’s what I propose."
      item.phase = "final"
      mirrorTranscript(detail)
    }
  })
  assert.equal(f.page.lines.at(-1).text, f.item.text)
  assert.equal(f.page.proposal.document, f.item.planDocument)
  assert.equal((await f.send("keep")).ok, true)
  const after = await f.refresh()
  assert.ok(after.lines.at(-1).text.includes(f.item.text))
  assert.ok(after.lines.at(-1).text.includes(f.item.planDocument))
})

test("an intervening closed review revokes the original choice at the same cursor", async (t) => {
  const f = await open(t)
  const choices = await f.inspect()
  f.detail.pendingPlanApproval = false
  assert.equal((await f.refresh()).proposal, undefined)
  f.detail.pendingPlanApproval = true
  const fresh = (await f.refresh()).proposal
  assert.notEqual(fresh.ticket, f.ticket)
  assert.equal(fresh.modes, undefined)
  assert.equal((await f.send(choices.token, "agent")).ok, false)
  assert.deepEqual(f.mutations(), [])
})

async function liveProposal(t, mode = "interactive") {
  const f = await open(t, { mode, prepare: ({ detail }) => detail.stateUpdates.pop() })
  return { ...f, live: liveAgent(f, "plan") }
}

test("a pending proposal is visible without starting the agent when its mode wasn't projected", async (t) => {
  const f = await liveProposal(t, "read-only")
  assert.equal(f.page.proposal.document, f.item.planDocument)
  assert.equal(f.ticket, undefined)
  assert.deepEqual(f.mutations(), [])
})

test("an unprojected proposal requires the live Plan mode before dismissal", async (t) => {
  const f = await liveProposal(t)
  assert.ok(f.ticket)
  assert.equal(f.live.reads, 0)
  assert.equal((await f.send("keep")).ok, true)
  assert.deepEqual(f.mutations(), [connection, keepPlan])
})

test("plan implementation verifies the live mode while clearing approval and before sending", async (t) => {
  const f = await liveProposal(t)
  const result = await f.inspect()
  assert.equal(result.current, "plan")
  assert.deepEqual(f.mutations(), [connection])
  const sent = await f.send(result.token, "agent")
  assert.equal(sent.ok, true)
  assert.deepEqual(f.mutations(), [
    connection,
    connection,
    keepPlan,
    changeMode,
    connection,
    implement
  ])
  assert.equal(f.prompts.length, 1)
  assert.equal(f.prompts[0].text, "Implement the plan.")
})

for (const action of ["keep", "inspect", "apply"]) {
  test("no approval is cleared if live Plan mode changes before " + action, async (t) => {
    const f = await liveProposal(t)
    let token = action
    if (action === "apply") token = (await f.inspect()).token
    f.live.active.modes.currentModeId = "agent-full-access"
    const result = await f.send(token, action === "apply" ? "agent" : "")
    assert.equal(result.ok, false)
    assert.ok(f.mutations().every((s) => s === connection))
    assert.equal(f.detail.pendingPlanApproval, true)
    assert.equal(f.prompts.length, 0)
  })
}

test("a declined live permission change cannot start implementation", async (t) => {
  const f = await liveProposal(t)
  const { token } = await f.inspect()
  f.live.ignore = true
  assert.equal((await f.send(token, "agent")).reason, "cleared")
  assert.equal((await f.send(token, "agent")).ok, false)
  assert.deepEqual(f.mutations(), [connection, connection, keepPlan, changeMode, connection])
  assert.equal(f.prompts.length, 0)
})
