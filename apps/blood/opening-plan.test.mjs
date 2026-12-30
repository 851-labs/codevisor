import assert from "node:assert/strict"
import { test } from "node:test"

import { uuid } from "./launch-skills-fixture.mjs"
import { planFixture } from "./opening-plan-fixture.mjs"

for (const harness of ["codex", "claude-code"]) {
  test(
    harness + " starts in verified Plan mode before a first prompt without a mode update row",
    async (t) => {
      const f = await planFixture(t, { harness })
      assert.match(f.inspection.plan_ticket, uuid)
      assert.notEqual(f.inspection.plan_ticket, f.inspection.skill_ticket)
      assert.deepEqual(f.writes(), [])
      const result = await f.send()
      assert.equal(result.delivery, "accepted")
      const path = "POST /v1/sessions/" + f.chat.page.session.id
      assert.deepEqual(f.writes(), [
        "POST /v1/workspaces",
        path + "/mode",
        path + "/connect",
        path + "/prompt"
      ])
      assert.equal(f.prompts.length, 1)
      assert.equal(f.prompts[0].messageId, f.ticket)
      assert.equal(f.chat.page.session.harnessAccountId, "team")
      assert.equal(f.actions.length, 1)
      assert.notEqual(f.actions[0].clientActionId, f.ticket)
      assert.deepEqual(await f.send({ retry: true }), result)
      assert.equal(f.prompts.length, 1)
      assert.equal(f.actions.length, 1)
    }
  )
}

test("a regular send with an advertised Plan choice stays deferred", async (t) => {
  const f = await planFixture(t)
  const reply = await f.send({ plan_ticket: "" })
  assert.equal(reply.delivery, "accepted")
  assert.equal(f.chat.page.session.agentSessionId, "")
  assert.equal(f.writes().length, 2)
  assert.equal(f.actions.length, 0)
})

test("side chat can start in Plan with a project skill", async (t) => {
  const query = { workspace: "workspace" }
  const f = await planFixture(t, { installed: false, query })
  const skill_ticket = f.inspection.skill_ticket
  const list = await f.open("@opening-skills:" + skill_ticket)
  assert.ok(list.skills.some((s) => s.invocation === "/style"))
  const reply = await f.send({ text: "/style verify it", run_location: "sideChat", skill_ticket })
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.side.id, f.chat.page.session.id)
  assert.equal(f.writes()[0], "POST /v1/sessions")
  assert.equal(f.prompts.length, 1)
  assert.ok(f.lookups().some((p) => p.endsWith("&sessionId=" + reply.side.id)))
})

test("a scratch chat can start in Plan with a native skill", async (t) => {
  const f = await planFixture(t, { query: { project: "" } })
  const skill_ticket = f.inspection.skill_ticket
  const list = await f.open("@opening-skills:" + skill_ticket)
  assert.ok(list.skills.some((s) => s.invocation === "/review"))
  const reply = await f.send({ text: "/review first", skill_ticket })
  assert.equal(reply.delivery, "accepted")
  assert.equal(f.writes()[0], "POST /v1/projects/scratch")
  assert.equal(f.prompts.length, 1)
})

test("an agent with mode, config and command rows can open in Plan", async (t) => {
  const f = await planFixture(t, {
    after: ({ page }) => {
      page.stateUpdates.push(
        { sessionUpdate: "current_mode_update", currentModeId: "plan" },
        { sessionUpdate: "available_commands_update", availableCommands: [] }
      )
    }
  })
  assert.equal((await f.send()).delivery, "accepted")
  assert.equal(f.prompts.length, 1)
})

test("an initialized agent can prove settings directly when there is no config row", async (t) => {
  const f = await planFixture(t, {
    after: ({ page }) => {
      page.stateUpdates = []
    }
  })
  assert.equal((await f.send()).delivery, "accepted")
  assert.equal(f.prompts.length, 1)
})

for (const [label, mutate] of [
  [
    "missing modes",
    (p) => {
      delete p.modes
    }
  ],
  [
    "unsupported current mode",
    (p) => {
      p.modes.currentModeId = "custom"
    }
  ],
  [
    "duplicate",
    (p) => {
      p.modes.availableModes.push(p.modes.availableModes[1])
    }
  ],
  [
    "ambiguous",
    (p) => {
      p.modes.availableModes[1].canonicalId = "ask"
    }
  ],
  [
    "hidden",
    (p) => {
      p.modes.availableModes[1].hidden = true
    }
  ],
  [
    "hidden provider",
    (p) => {
      p.private = true
    }
  ]
]) {
  test(label + " cannot offer Plan", async (t) => {
    const f = await planFixture(t, { configure: (_, p) => mutate(p) })
    assert.equal(f.inspection.plan_ticket, undefined)
    const reply = await f.send({ plan_ticket: f.inspection.skill_ticket })
    assert.equal(reply.delivery, "blocked")
    assert.deepEqual(f.writes(), [])
  })
}

for (const [label, change] of [
  ["skill ticket", (f) => ({ plan_ticket: f.inspection.skill_ticket })],
  ["launch ticket", (f) => ({ plan_ticket: f.ticket })],
  ["invalid ticket", () => ({ plan_ticket: 42 })],
  ["wrong model", () => ({ model: "large" })],
  ["wrong project", () => ({ project: "other" })],
  [
    "stale selection",
    async (f) => {
      await f.inspect({ ...f.query, model: "large" })
    }
  ],
  [
    "changed account",
    (f) => {
      f.provider.harness.auth.activeAccountId = "another"
    }
  ],
  [
    "mode changed",
    (f) => {
      f.provider.modes.availableModes[1].description = "Different access."
    }
  ]
]) {
  test(label + " stops Plan before creation", async (t) => {
    const f = await planFixture(t)
    const reply = await f.send(await change(f))
    assert.equal(reply.delivery, "blocked")
    assert.deepEqual(f.writes(), [])
  })
}

for (const [label, mutate] of [
  [
    "existing runtime",
    ({ page }) => {
      page.session.agentSessionId = "existing"
    }
  ],
  [
    "unknown starting state",
    ({ page }) => {
      page.stateUpdates = [{ sessionUpdate: "available_commands_update" }]
    }
  ],
  [
    "changed creation",
    ({ page }) => {
      page.session.createdAt = "2026-08-01T00:00:00.000Z"
    }
  ],
  [
    "ongoing setup",
    ({ page }) => {
      page.setupActivities = [{ state: "running" }]
    }
  ]
]) {
  test(label + " blocks the Plan mutation", async (t) => {
    const f = await planFixture(t, { before: mutate })
    const reply = await f.send()
    assert.equal(reply.delivery, "blocked")
    assert.equal(f.actions.length, 0)
    assert.deepEqual(f.prompts, [])
  })
}

for (const [label, result] of Object.entries({
  disconnect: { disconnect: true },
  "wrong receipt": { status: 202, body: { modeId: "agent" } },
  "missing receipt": { status: 202, body: {} },
  "wrong status": { status: 200, body: { modeId: "plan" } },
  "unstarted agent": { status: 202, body: { modeId: "plan" } },
  conflict: { status: 409, body: {} }
})) {
  test(label + " neither prompts nor reapplies the mode", async (t) => {
    const f = await planFixture(t, { apply: () => result })
    const reply = await f.send()
    assert.equal(reply.delivery, "blocked")
    assert.deepEqual(await f.send({ retry: true }), reply)
    assert.equal(f.actions.length, 1)
    assert.deepEqual(f.prompts, [])
  })
}

for (const [label, mutate] of [
  [
    "changed account",
    ({ page }) => {
      page.session.harnessAccountId = "another"
    }
  ],
  [
    "changed server",
    ({ page }) => {
      page.session.serverId = "another"
    }
  ],
  [
    "session replacement",
    ({ page }) => {
      page.session.createdAt = "2026-08-01T00:00:00.000Z"
    }
  ],
  [
    "workspace replacement",
    ({ response }) => {
      response.workspace.createdAt = "2026-08-01T00:00:00.000Z"
    }
  ],
  [
    "changed checkout",
    ({ page }) => {
      page.session.checkoutId = "another"
    }
  ],
  [
    "second agent",
    ({ navigation, page }) => {
      navigation.sessions[0].agentSessionId = page.session.agentSessionId
    }
  ],
  [
    "stale cursor",
    ({ page }) => {
      page.eventCursor = 0
    }
  ],
  [
    "active turn",
    ({ page }) => {
      page.session.sidebarState = "working"
    }
  ],
  [
    "attention",
    ({ page }) => {
      page.session.latestAttentionSequence = 1
    }
  ],
  [
    "pending queue",
    ({ page }) => {
      page.promptQueue = [{ text: "another" }]
    }
  ],
  [
    "conversation",
    ({ page }) => {
      page.items = [{ id: "one" }]
    }
  ],
  [
    "mode disagreement",
    ({ page }) => {
      page.stateUpdates.push({ sessionUpdate: "current_mode_update", currentModeId: "agent" })
    }
  ],
  [
    "foreign config",
    ({ page }) => {
      page.stateUpdates[0].sessionId = "another"
    }
  ],
  [
    "private config",
    ({ page }) => {
      page.stateUpdates[0].isPrivate = true
    }
  ],
  [
    "duplicate config",
    ({ page }) => {
      page.stateUpdates.push(page.stateUpdates[0])
    }
  ],
  [
    "missing choice",
    ({ page }) => {
      page.session.unavailableConfigSelections = { model: "lite" }
    }
  ],
  [
    "different model",
    ({ page }) => {
      page.stateUpdates[0].configOptions[0].currentValue = "large"
    }
  ],
  [
    "unknown state",
    ({ page }) => {
      page.stateUpdates.push({ sessionUpdate: "unknown" })
    }
  ],
  [
    "missing runtime",
    ({ runtime }) => {
      delete runtime.modes
    }
  ],
  [
    "unconfirmed Plan",
    ({ runtime }) => {
      runtime.modes.currentModeId = "agent-full-access"
    }
  ],
  [
    "different agent",
    ({ runtime }) => {
      runtime.sessionId = "elsewhere"
    }
  ],
  [
    "different effective choice",
    ({ runtime }) => {
      runtime.configOptions[0].currentValue = "large"
    }
  ],
  [
    "different advertised access",
    ({ runtime }) => {
      runtime.modes.availableModes[1].description = "Different."
    }
  ],
  [
    "unapplied selection",
    ({ runtime }) => {
      runtime.unappliedConfigSelections = { model: "lite" }
    }
  ]
]) {
  test(label + " after mode initialization blocks the first prompt", async (t) => {
    const f = await planFixture(t, { after: mutate })
    const reply = await f.send()
    assert.equal(reply.delivery, "blocked")
    assert.equal(f.actions.length, 1)
    assert.deepEqual(f.prompts, [])
  })
}

for (const [label, mutate] of [
  [
    "agent changed",
    ({ page }) => {
      page.session.agentSessionId = "other"
    }
  ],
  [
    "mode changed",
    ({ page }) => {
      page.stateUpdates.push({ sessionUpdate: "current_mode_update", currentModeId: "agent" })
    }
  ],
  [
    "model drift",
    ({ page }) => {
      page.stateUpdates[0].configOptions[0].currentValue = "large"
    }
  ],
  [
    "conversation changed",
    ({ page }) => {
      page.conversation = [{ id: "one" }]
    }
  ],
  [
    "private activity",
    ({ page }) => {
      page.private = true
    }
  ]
]) {
  test(label + " just before prompting blocks dispatch", async (t) => {
    const f = await planFixture(t, { connect: mutate })
    const reply = await f.send()
    assert.equal(reply.delivery, "blocked")
    assert.equal(f.writes().at(-1).endsWith("/connect"), true)
    assert.deepEqual(f.prompts, [])
  })
}

test("a declined Plan keeps the new workspace visible and the prompt unsent", async (t) => {
  const f = await planFixture(t, { apply: () => ({ status: 403, body: {} }) })
  const reply = await f.send()
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.reason, "mode")
  assert.equal(reply.workspace.home.id, f.chat.page.session.id)
  assert.equal(f.prompts.length, 0)
  assert.equal(f.actions.length, 1)
})

for (const changed of [false, true]) {
  test("a declined Plan retains only its own side chat, changed=" + changed, async (t) => {
    const f = await planFixture(t, {
      query: { workspace: "workspace" },
      installed: false,
      apply(_, { page }) {
        if (changed) page.session.harnessAccountId = "different"
        return { status: 409, body: {} }
      }
    })
    const reply = await f.send({ run_location: "sideChat" })
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.reason, changed ? "owner" : "mode")
    assert.equal(reply.side?.id, changed ? undefined : f.chat.page.session.id)
    assert.equal(f.prompts.length, 0)
    assert.equal(f.actions.length, 1)
  })
}

for (const response of [{ status: 202 }, { status: 500 }, { disconnect: true }]) {
  test(
    "a failed live confirmation blocks delivery " + (response.status ?? "disconnect"),
    async (t) => {
      const f = await planFixture(t, { connect: ({ runtime }) => ({ ...response, body: runtime }) })
      const reply = await f.send()
      assert.equal(reply.delivery, "blocked")
      assert.equal(reply.workspace.home.id, f.chat.page.session.id)
      assert.deepEqual(await f.send({ retry: true }), reply)
      assert.equal(f.actions.length, 1)
      assert.equal(f.prompts.length, 0)
    }
  )
}

test("a lost Plan check leaves a fresh explicit send, never a replay of the launch ticket", async (t) => {
  let inspected = 0
  const f = await planFixture(t, {
    connect: () => (++inspected === 1 ? { disconnect: true } : undefined)
  })
  const reply = await f.send()
  const session = f.chat.page.session.id
  assert.equal(reply.delivery, "blocked")
  assert.equal(f.prompts.length, 0)
  const send = (ticket) =>
    f.submit({ session, ticket, retry: false, text: "Review the layout", files: [] })
  assert.equal(await send(f.ticket), "blocked")
  const page = await f.open(session)
  assert.match(page.ticket, uuid)
  assert.notEqual(page.ticket, f.ticket)
  assert.equal(await send(f.ticket), "blocked")
  assert.equal(f.prompts.length, 0)
  assert.equal(await send(page.ticket), "accepted")
  assert.equal(inspected, 2)
  assert.equal(f.actions.length, 1)
  assert.deepEqual(
    f.prompts.map((p) => p.text),
    ["Review the layout"]
  )
})
