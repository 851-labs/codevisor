import assert from "node:assert/strict"
import { test } from "node:test"

import { modeReply } from "./agent-modes.mjs"
import { sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { connection, liveAgent } from "./mode-runtime-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const endpoint = "POST /v1/sessions/" + sessionId + "/mode"

async function fixture(t, { access = "interactive", claude = false, prepare } = {}) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { pages, detail, requests } = server
  const navigation = pages.get("/v1/navigation")
  const id = claude ? "claude-code" : "codex"
  const current = claude ? "default" : "agent"
  setSession({ navigation, detail }, { harnessId: id })
  detail.stateUpdates[1].currentModeId = current
  const provider = {
    harness: {
      id,
      readiness: { state: "ready" },
      enabled: true,
      auth: { activeAccountId: "private-account" }
    },
    configOptions: [],
    modes: {
      currentModeId: current,
      availableModes: [
        {
          id: current,
          canonicalId: "ask",
          name: "Agent",
          description: "Ask before running commands."
        },
        {
          id: "plan",
          canonicalId: "plan",
          name: "Plan",
          description: claude
            ? "Reads and plans only; presents a plan before making changes."
            : "Plans first with full system access and no command approvals."
        }
      ]
    }
  }
  pages.set("/v1/capabilities", { harnesses: [provider] })
  const writes = []
  routes[endpoint] = (body) => {
    writes.push(body)
    detail.stateUpdates[1].currentModeId = body.modeId
    detail.eventCursor++
    return { status: 202, body: { modeId: body.modeId } }
  }
  prepare?.(detail)
  const client = await managedClient(server.home, access)
  t.after(() => client.close())
  const open = () => client.open(sessionId)
  const page = await open()
  const inspect = { session: sessionId, ticket: page.config?.ticket, field: "inspect", value: "" }
  const send = (request) => modeReply("@mode:" + JSON.stringify(request), client.mode)
  return {
    client,
    open,
    inspect,
    page,
    provider,
    send,
    writes,
    detail,
    navigation,
    routes,
    requests
  }
}

for (const claude of [false, true]) {
  test(
    "explicit plan selection on " +
      (claude ? "Claude" : "Codex") +
      " confirms both mode and chat without a prompt",
    async (t) => {
      const { open, inspect, page, send, writes, requests } = await fixture(t, { claude })
      const initial = claude ? "default" : "agent"
      assert.equal(page.config.agent_mode, initial)
      assert.ok(!requests.some((x) => x.includes("capabilities")))
      const reply = await send(inspect)
      assert.equal(reply.ok, true)
      assert.equal(reply.agent_modes.current, initial)
      assert.match(
        reply.agent_modes.options[1].description,
        claude ? /Reads and plans/ : /full system access/
      )
      assert.ok(!JSON.stringify(reply).includes("private-account"))
      assert.deepEqual(writes, [])
      const action = { ...inspect, field: reply.agent_modes.token, value: "plan" }
      assert.equal((await send(action)).ok, true)
      assert.equal((await send(action)).ok, false)
      assert.deepEqual(Object.keys(writes[0]).toSorted(), ["clientActionId", "modeId"])
      assert.equal(writes[0].modeId, "plan")
      const after = await open()
      assert.equal(after.config.agent_mode, "plan")
      assert.equal(after.goal_ticket, undefined)
      const inspectAgain = { ...inspect, ticket: after.config.ticket }
      const second = await send(inspectAgain)
      assert.equal(second.agent_modes.current, "plan")
      assert.equal(
        (await send({ ...inspectAgain, field: second.agent_modes.token, value: initial })).ok,
        true
      )
      assert.deepEqual(
        writes.map((row) => row.modeId),
        ["plan", initial]
      )
      assert.deepEqual(
        requests.filter((x) => !x.startsWith("GET ")),
        [endpoint, endpoint]
      )
    }
  )
}

test("read-only, malformed, unavailable and unrelated modes cannot offer changes", async (t) => {
  const read = await fixture(t, { access: "read-only" })
  assert.equal(read.client.mode, undefined)
  assert.equal(read.page.config, undefined)
  for (const prepare of [
    (p) => p.stateUpdates.pop(),
    (p) => {
      p.stateUpdates[1].hidden = true
    },
    (p) => {
      p.stateUpdates[1].currentModeId = "unknown"
    },
    (p) => {
      p.goal = { status: "active" }
    }
  ]) {
    const { page, send, inspect, writes, routes } = await fixture(t, { prepare })
    routes[connection] = () => ({ status: 404, body: {} })
    assert.equal(page.config?.agent_mode, undefined)
    assert.equal((await send(inspect)).ok, false)
    assert.deepEqual(writes, [])
  }
})

for (const [reason, mutate] of [
  [
    "agent",
    (f) => {
      f.detail.session.agentSessionId = "changed"
    }
  ],
  [
    "checkout",
    (f) => {
      f.navigation.workspaces[0].createdAt = "2027-01-01T01:00:00Z"
    }
  ],
  [
    "permission text",
    (f) => {
      f.provider.modes.availableModes[1].description = "Uses different permissions."
    }
  ],
  [
    "permission class",
    (f) => {
      f.provider.modes.availableModes[1].canonicalId = "fullAccess"
    }
  ],
  [
    "account",
    (f) => {
      f.provider.harness.auth.activeAccountId = "another"
    }
  ],
  [
    "duplicate mode",
    (f) => f.provider.modes.availableModes.push(f.provider.modes.availableModes[1])
  ],
  [
    "hidden mode",
    (f) => {
      f.provider.modes.availableModes[1].hidden = true
    }
  ],
  [
    "stale mode",
    (f) => {
      f.detail.stateUpdates[1].currentModeId = "read-only"
    }
  ],
  [
    "ready state",
    (f) => {
      f.provider.harness.readiness.state = "checking"
    }
  ]
]) {
  test("a change to " + reason + " invalidates a mode confirmation", async (t) => {
    const f = await fixture(t)
    const { agent_modes } = await f.send(f.inspect)
    mutate(f)
    const result = await f.send({ ...f.inspect, field: agent_modes.token, value: "plan" })
    assert.equal(result.ok, false)
    assert.deepEqual(f.writes, [])
  })
}

test("unadvertised values, stale confirmation, extras and session mismatch cannot switch modes", async (t) => {
  const { send, inspect, writes } = await fixture(t)
  const { agent_modes } = await send(inspect)
  const selection = { ...inspect, field: agent_modes.token, value: "plan" }
  for (const patch of [
    { value: "agent-full-access" },
    { value: "agent" },
    { field: "guess" },
    { ticket: "foreign" },
    { session: "other" },
    { extra: true }
  ])
    assert.equal((await send({ ...selection, ...patch })).ok, false)
  await send(inspect)
  assert.equal((await send(selection)).ok, false)
  assert.deepEqual(writes, [])
})

for (const result of [
  { status: 200, body: { modeId: "plan" } },
  { status: 202, body: { modeId: "agent" } },
  { status: 202, body: { modeId: "plan" } }
]) {
  test(
    "a missing or unconfirmed mode change is never repeated " + JSON.stringify(result),
    async (t) => {
      const { routes, inspect, send, requests } = await fixture(t)
      routes[endpoint] = () => result
      const { agent_modes } = await send(inspect)
      const action = { ...inspect, field: agent_modes.token, value: "plan" }
      assert.equal((await send(action)).reason, "unknown")
      assert.equal((await send(action)).ok, false)
      assert.deepEqual(
        requests.filter((r) => r === endpoint),
        [endpoint]
      )
    }
  )
}

async function withoutMode(t, claude = false) {
  const f = await fixture(t, { claude, prepare: (page) => page.stateUpdates.pop() })
  const state = liveAgent(f, claude ? "default" : "agent")
  f.provider.modes.currentModeId = "plan"
  return { ...f, state }
}

for (const claude of [false, true]) {
  test(
    "the active " +
      (claude ? "Claude" : "Codex") +
      " session supplies the mode only when inspected",
    async (t) => {
      const f = await withoutMode(t, claude)
      assert.equal(f.page.config.agent_mode, undefined)
      assert.equal(f.page.config.inspect_modes, true)
      assert.ok(f.page.ticket)
      assert.equal(f.state.reads, 0)
      assert.equal(
        f.requests.some((r) => r.includes("capabilities")),
        false
      )
      const response = await f.send(f.inspect)
      assert.equal(response.ok, true)
      assert.equal(response.agent_modes.current, claude ? "default" : "agent")
      assert.equal(f.state.reads, 1)
      assert.deepEqual(f.writes, [])
      const action = { ...f.inspect, field: response.agent_modes.token, value: "plan" }
      assert.equal((await f.send(action)).ok, true)
      assert.equal((await f.send(action)).ok, false)
      assert.equal(f.state.active.modes.currentModeId, "plan")
      assert.deepEqual(
        f.requests.filter((r) => r.startsWith("POST ")),
        [connection, connection, endpoint, connection]
      )
      const updated = await f.open()
      assert.equal(f.state.reads, 3)
      assert.equal(
        (await f.send({ ...f.inspect, ticket: updated.config.ticket })).agent_modes.current,
        "plan"
      )
      assert.equal(f.writes.length, 1)
    }
  )
}

for (const [description, edit] of [
  [
    "different agent",
    (r) => {
      r.sessionId = "other"
    }
  ],
  [
    "unapplied configuration",
    (r) => {
      r.unappliedConfigSelections = { model: "other" }
    }
  ],
  [
    "missing model",
    (r) => {
      r.configOptions = []
    }
  ],
  [
    "hidden response",
    (r) => {
      r.hidden = true
    }
  ],
  [
    "hidden setting",
    (r) => {
      r.configOptions[0].hidden = true
    }
  ],
  [
    "secret mode",
    (r) => {
      r.modes.availableModes[0].private = true
    }
  ],
  [
    "missing modes",
    (r) => {
      delete r.modes
    }
  ],
  [
    "unknown current mode",
    (r) => {
      r.modes.currentModeId = "auto"
    }
  ],
  [
    "changed permission",
    (r) => {
      r.modes.availableModes[0].description = "Different permissions."
    }
  ]
]) {
  test("live mode inspection rejects " + description + " without a mode write", async (t) => {
    const f = await withoutMode(t)
    edit(f.state.active)
    assert.equal((await f.send(f.inspect)).reason, "unavailable")
    assert.equal(f.state.reads, 1)
    assert.deepEqual(f.writes, [])
  })
}

test("a changed live mode invalidates the open confirmation even at the same event cursor", async (t) => {
  const f = await withoutMode(t)
  const { agent_modes } = await f.send(f.inspect)
  f.state.active.modes.currentModeId = "plan"
  const apply = { ...f.inspect, field: agent_modes.token, value: "plan" }
  assert.equal((await f.send(apply)).reason, "changed")
  assert.equal(f.state.reads, 2)
  assert.deepEqual(f.writes, [])
})

test("an accepted mode change without an effective change is unconfirmed and cannot be replayed", async (t) => {
  const f = await withoutMode(t)
  f.state.ignore = true
  const { agent_modes } = await f.send(f.inspect)
  const apply = { ...f.inspect, field: agent_modes.token, value: "plan" }
  assert.equal((await f.send(apply)).reason, "unknown")
  assert.equal((await f.send(apply)).reason, "changed")
  assert.equal(f.state.reads, 3)
  assert.equal(f.writes.length, 1)
})
