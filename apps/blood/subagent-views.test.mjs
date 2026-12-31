import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { sessionId, setSession } from "./delivery-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { agentCall, agentFixture, agentMessage, installThread } from "./subagent-fixture.mjs"
import { progressServer } from "./turn-progress-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }

async function load(client, route) {
  const first = await client.open(route)
  assert.deepEqual(first, { ok: true, route, waiting: true })
  for (;;) {
    await setImmediate()
    const next = await client.open(route)
    if (!next.waiting) return next
  }
}

async function chat(t, options) {
  const fixture = await agentFixture(t, options)
  const client = await managedClient(fixture.home, options?.mode ?? "read-only")
  t.after(() => client.close())
  const tail = await client.open(sessionId)
  let line = tail.lines.find((row) => row.message === fixture.item.id)
  if (!line) {
    const earlier = await client.open("history:" + sessionId + ":" + tail.before)
    line = earlier.lines.find((row) => row.message === fixture.item.id)
  }
  const page = await client.open(line.detail)
  assert.equal(page.steps.length, 1)
  const [step] = page.steps
  assert.equal(step.kind, "agent")
  assert.equal(step.text, fixture.label)
  assert.ok(step.agent)
  assert.equal(openRoute(step.agent), true)
  return { ...fixture, client, route: step.agent, key: line.detail }
}

test(
  "worked agent opens a read-only transcript and a distinct nested agent without leaking identifiers",
  posix,
  async (t) => {
    const { client, label, route, original, findings, key, requests } = await chat(t)
    const result = await load(client, route)
    assert.equal(result.ok, true)
    assert.equal(result.following, false)
    assert.equal(result.agent.title, label)
    assert.equal(result.agent.status, "completed")
    const { rows } = result.agent
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["prompt", "commentary", "tool", "agent", "answer"]
    )
    assert.equal(rows[0].text, original)
    assert.equal(rows[2].text, "Read Theme.swift")
    assert.equal(rows[4].text, findings)
    assert.doesNotMatch(
      JSON.stringify(result),
      /design-review|colors-review|design-thread|verification-1|Both samples|toolCallId|rawInput/
    )
    assert.equal((await client.open(key)).steps[0].agent, route)
    const child = rows[3].agent
    assert.notEqual(child, route)
    const nested = await load(client, child)
    assert.deepEqual(nested.agent.rows, [
      { kind: "prompt", text: "Check the text on both backgrounds." },
      { kind: "answer", text: "Both samples passed the contrast check." }
    ])
    assert.equal(
      requests.every((value) => value.startsWith("GET ")),
      true
    )
  }
)

test(
  "a generating agent opens directly from Working and settles under the same viewer",
  posix,
  async (t) => {
    let finished = false
    const fixture = await progressServer(t, {
      details(body) {
        const status = finished ? "completed" : "in_progress"
        const item = { id: body.itemId }
        body.entries = [agentCall(1, "spawn", { status })]
        if (finished)
          body.entries.push(agentMessage(item, 2, "spawn", "The light appearance is ready."))
        return { status: 200, body }
      }
    })
    const client = await managedClient(fixture.home, "interactive")
    t.after(() => client.close())
    const initial = await client.open(sessionId)
    const step = initial.progress.steps[0]
    assert.equal(step.text, "Verify sidebar colors")
    assert.ok(step.agent)
    const pending = await load(client, step.agent)
    assert.equal(pending.agent.status, "in_progress")
    assert.equal(pending.following, true)
    finished = true
    fixture.advance("settled")
    const next = await load(client, step.agent)
    assert.equal(next.agent.status, "completed")
    assert.equal(next.agent.rows.at(-1).text, "The light appearance is ready.")
    assert.equal(next.following, false)
    assert.ok(next.cursor > pending.cursor)
  }
)

test(
  "an agent offered by a prepended turn follows a later continuation with matching task identity",
  posix,
  async (t) => {
    const s = await chat(t, { count: 18, index: 3 })
    const latest = s.items.at(-1)
    installThread(s, latest, [
      agentCall(10, "resume", {
        rawInput: { message: "Check the icon too." },
        _meta: { codevisorSubagent: { taskId: "design-thread", continues: true } }
      }),
      agentMessage(latest, 11, "resume", "It also passes."),
      agentCall(12, "sibling", {
        rawInput: { prompt: "Sibling prompt." },
        _meta: { codevisorSubagent: { taskId: "other" } }
      }),
      agentMessage(latest, 13, "sibling", "Sibling answer.")
    ])
    s.refresh()
    const result = await load(s.client, s.route)
    assert.deepEqual(result.agent.rows.slice(-2), [
      { kind: "prompt", text: "Check the icon too." },
      { kind: "answer", text: "It also passes." }
    ])
    assert.doesNotMatch(JSON.stringify(result), /Sibling/)
  }
)

test(
  "viewer addresses cannot be guessed from agent IDs, copied into a fresh reader or extended",
  posix,
  async (t) => {
    const s = await chat(t)
    const fresh = await managedClient(s.home, "read-only")
    t.after(() => fresh.close())
    const start = s.requests.length
    for (const suffix of ["design-review", s.route.slice(11) + "/unused", "x", s.route]) {
      const route = "@subagent:" + suffix
      assert.equal(openRoute(route), false)
      await assert.rejects(s.client.open(route))
    }
    await assert.rejects(fresh.open(s.route))
    assert.equal(s.requests.length, start)
  }
)

for (const [scenario, change] of [
  ["a new connected agent", (s) => setSession(s, { agentSessionId: "replacement" })],
  ["a hidden session", (s) => setSession(s, { metadata: { hidden: true } })],
  [
    "a replaced item",
    (s) => {
      s.item.createdAt = s.item.updatedAt
    }
  ],
  [
    "a private mirror",
    (s) => {
      s.detail.conversation.at(-1).private = true
    }
  ],
  [
    "a cursor rollback",
    (s) => {
      s.detail.eventCursor--
    }
  ],
  [
    "a different task",
    (s) => {
      s.entries[0].payload._meta.codevisorSubagent.taskId = "other"
    }
  ],
  [
    "a moved spawn",
    (s) => {
      s.entries[0].position = 0
      s.entries[0].payload.statePosition = 0
    }
  ],
  [
    "a nested replacement",
    (s) => {
      s.entries[0].payload.parentToolCallId = "changed"
    }
  ],
  [
    "a conflicting session",
    (s) => {
      s.entries[2].payload.sessionId = "different"
    }
  ],
  [
    "a duplicate call",
    (s) => {
      s.entries.push(agentCall(8))
    }
  ]
])
  test("a previously issued subagent viewer rejects " + scenario, posix, async (t) => {
    const s = await chat(t)
    change(s)
    assert.deepEqual(await load(s.client, s.route), { ok: false, route: s.route })
  })

test("a changed workspace during projection cannot publish the late result", posix, async (t) => {
  const s = await chat(t)
  const original = s.routes[s.details]
  s.routes[s.details] = () => {
    s.navigation.panes.length = 0
    return original()
  }
  assert.deepEqual(await load(s.client, s.route), { ok: false, route: s.route })
})
