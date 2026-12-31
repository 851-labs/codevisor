import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { mirrorTranscript } from "./delivery-fixture.mjs"
import { historyMessage } from "./history-fixture.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { agentCall, agentMessage } from "./subagent-fixture.mjs"

async function issued(t) {
  const f = await activeOffice(t)
  const { page } = f.data
  page.items = [historyMessage(0, false), historyMessage(1, true)].map((item) => ({
    ...item,
    sessionId: f.id
  }))
  mirrorTranscript(page)
  const item = page.items.at(-1)
  item.hasDetails = true
  item.revision = 8
  f.nav.eventCursor = page.eventCursor = 20
  const path = "sessions/" + f.id + "/transcript/" + item.id + "/details?after=latest"
  const entries = [
    agentCall(),
    agentMessage(item, 2, "design-review"),
    agentCall(3, "secondary", {
      title: "Agent: Review the header",
      parentToolCallId: "design-review",
      rawInput: { prompt: "Inspect the heading." },
      _meta: { codevisorSubagent: { taskId: "child" } }
    }),
    agentMessage(item, 4, "secondary", "The remote header passes."),
    agentMessage(item, 5, "design-review", "I reviewed both appearances.")
  ]
  const get = f.data.get
  f.data.get = async (key) => {
    if (key === path)
      return { itemId: item.id, revision: item.revision, eventCursor: page.eventCursor, entries }
    return get(key)
  }
  const tail = await f.relay(f.id)
  assert.equal(tail.ok, true)
  const line = tail.lines.find((row) => row.message === item.id)
  assert.ok(line.detail)
  const activity = await f.relay(line.detail)
  assert.equal(activity.ok, true)
  const [step] = activity.steps
  assert.equal(step.kind, "agent")
  assert.match(step.agent, /^@subagent:[a-f0-9-]{36}$/)
  return { ...f, item, path, entries, route: step.agent }
}

async function view(f, route = f.route) {
  for (let retry = 0; retry < 150; retry++) {
    const result = await f.relay(route)
    assert.equal(result.route, route)
    if (!result.waiting) return result
    await setImmediate()
  }
  throw new Error("Waiting for remote transcript")
}

test(
  "remote subagent and nested activity open on the issuing machine and retain opaque routes",
  mac,
  async (t) => {
    const f = await issued(t)
    const result = await view(f)
    assert.equal(result.ok, true)
    assert.equal(result.agent.status, "completed")
    assert.equal(result.agent.title, "Verify sidebar colors")
    assert.doesNotMatch(JSON.stringify(result), /design-review|\/srv|design-thread|secondary/)
    const nested = result.agent.rows.find((row) => row.kind === "agent")
    assert.ok(nested.agent)
    assert.notEqual(nested.agent, f.route)
    const child = await view(f, nested.agent)
    assert.equal(child.agent.rows.at(-1).text, "The remote header passes.")
    assert.equal(result.agent.rows.at(-1).text, "I reviewed both appearances.")
    assert.ok(f.pair.requests.some(({ path }) => path === "/v1/" + f.path))
    assert.deepEqual(f.local, [])
    assert.equal(f.data.log.length, 2)
  }
)

test("remote subagent addresses cannot be used in another room or guessed", mac, async (t) => {
  const f = await issued(t)
  const before = f.pair.requests.length
  assert.equal((await f.next("@peer:" + randomUUID() + ":" + f.route)).ok, false)
  assert.equal((await f.relay("@subagent:" + randomUUID())).ok, false)
  assert.equal(f.pair.requests.length, before)
  assert.deepEqual(f.local, [])
})

test(
  "remote subagent activity is revoked after a machine loses its parent workspace",
  mac,
  async (t) => {
    const f = await issued(t)
    f.nav.workspaces = []
    const result = await view(f)
    assert.equal(result.ok, false)
    assert.equal(result.agent, undefined)
    assert.deepEqual(f.local, [])
  }
)
