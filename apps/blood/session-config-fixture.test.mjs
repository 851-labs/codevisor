import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { fetch } from "./mac/loopback.mjs"
import { runningTurn } from "./running-turn.mjs"
import { configServer } from "./session-config-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"
import { read, readChat } from "./worktree-http.mjs"

const posixOnly = { skip: process.platform === "win32" }
const session = "sessions/" + sessionId
const config = "/v1/" + session + "/config"

test("a config pick updates the live chat and both session summaries", posixOnly, async (t) => {
  const server = await connect(t, { items: ["Check the result."] })
  const before = await server.snapshot()
  assert.equal(before.page.session.configSelections.effort, "high")

  const pick = { configId: "effort", value: "medium" }
  const reply = await server.post(pick)
  assert.deepEqual(server.picks, [pick])
  assert.deepEqual(server.writes(), ["POST " + config])

  const { page, navigation, queue } = await server.snapshot()
  const selections = { model: "gpt-5.4", effort: "medium", speed: "standard" }
  assert.deepEqual(page.session.configSelections, selections)
  assert.deepEqual(navigation.sessions[0].configSelections, selections)
  assert.ok(page.eventCursor > before.page.eventCursor)
  assert.ok(navigation.eventCursor > before.navigation.eventCursor)
  assert.deepEqual(page.items, before.page.items)
  assert.deepEqual(queue, before.queue)
  assert.deepEqual(page.promptQueue, queue)

  const { configOptions } = page.stateUpdates[0]
  assert.deepEqual(reply, { status: 202, body: { configId: "effort", configOptions } })
  assert.deepEqual(
    configOptions.map(({ id, category, currentValue }) => [id, category, currentValue]),
    [
      ["model", "model", "gpt-5.4"],
      ["effort", "thought_level", "medium"],
      ["speed", "speed", "standard"]
    ]
  )
  assert.equal(page.stateUpdates[0].sessionUpdate, "config_option_update")
  assert.deepEqual(page.stateUpdates.slice(1), before.page.stateUpdates.slice(1))
  assert.deepEqual(server.updates, page.stateUpdates)
})

test("a speed retry replays its receipt without undoing a model change", posixOnly, async (t) => {
  const { post, snapshot, picks } = await connect(t)
  const speed = { configId: "speed", value: "fast", clientActionId: "speed-1" }
  const model = { configId: "model", value: "gpt-5.3-codex" }
  const first = await post(speed)
  assert.equal(first.status, 202)
  const fast = await snapshot()
  assert.equal(fast.page.session.configSelections.speed, "fast")
  assert.deepEqual(first.body.configOptions, fast.page.stateUpdates[0].configOptions)

  assert.equal((await post(model)).status, 202)
  const changed = await snapshot()
  assert.equal(changed.page.session.configSelections.model, model.value)
  assert.equal(changed.page.session.configSelections.speed, "standard")

  assert.deepEqual(await post(speed), first)
  assert.deepEqual(await snapshot(), changed)
  assert.deepEqual(picks, [speed, model, speed])
})

test("invalid requests and failed picks leave the session unchanged", posixOnly, async (t) => {
  const { configure, post, snapshot } = await connect(t)
  const before = await snapshot()
  const pick = { configId: "effort", value: "medium" }
  for (const body of [
    { id: "effort", value: "medium" },
    { ...pick, value: 1 },
    { ...pick, clientActionId: null }
  ]) {
    const reply = await post(body)
    assert.equal(reply.status, 400)
    assert.equal(typeof reply.body.error, "string")
  }
  assert.equal((await post({ ...pick, configId: "unknown" })).status, 500)

  configure(() => ({ status: 503, body: { error: "Unavailable" } }))
  assert.equal((await post(pick)).status, 503)
  assert.deepEqual(await snapshot(), before)
  configure()
  assert.equal((await post(pick)).status, 202)
})

async function connect(t, options) {
  const server = await configServer(t, options)
  const { port } = server.record
  const get = (route) => read(port, route, undefined, t.signal)
  const info = await get("info")

  async function snapshot() {
    const chat = await readChat(session, get)
    const route = projectNavigation(info, chat.navigation).routes.get(sessionId)
    assert.ok(runningTurn(route, chat.navigation, chat.page))
    return chat
  }

  async function post(body) {
    const response = await fetch("http://127.0.0.1:" + port + config, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: t.signal
    })
    return { status: response.status, body: await response.json() }
  }

  return { ...server, snapshot, post }
}
