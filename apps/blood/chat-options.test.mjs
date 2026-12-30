import assert from "node:assert/strict"
import { test } from "node:test"

import { chatOptions } from "./conversation-model.mjs"
import {
  later,
  messageId,
  mirrorTranscript,
  option,
  select,
  sessionId,
  setSession
} from "./delivery-fixture.mjs"
import { configServer } from "./session-config-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sessionPath = "/v1/sessions/" + sessionId

async function connect(t, prepare) {
  const server = await configServer(t)
  prepare?.(server)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

function fields(server) {
  const update = server.updates.findLast((row) => row.sessionUpdate === "config_option_update")
  return update.configOptions
}

async function snapshot(client) {
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.match(page.config?.ticket, /\S/)
  assert.doesNotMatch(JSON.stringify(page), /"(?:config_options|configOptions)":/)
  return page.config
}

function parameter(config, field) {
  const setting = config.parameters.find((entry) => entry.field === field)
  assert.ok(setting, field)
  return setting
}

function pick(config, field, value) {
  const setting = config.model?.field === field ? config.model : parameter(config, field)
  assert.ok(
    setting.options.some((choice) => choice.id === value),
    field + " " + value
  )
  return { session: sessionId, ticket: config.ticket, field, value }
}

async function change(server, request) {
  const { ticket, field, value } = request
  const reply = await server.client.config(request)
  assert.deepEqual(reply, { route: "@config", ok: true, ticket })
  assert.deepEqual(server.writes(), ["POST " + sessionPath + "/config"])
  const picks = server.picks.map((body) => [body.configId, body.value])
  assert.deepEqual(picks, [[field, value]])
  return snapshot(server.client)
}

function assertFailure(reply) {
  assert.equal(reply.route, "@config")
  assert.equal(reply.ok, false)
  assert.ok(["changed", "unknown", "rejected"].includes(reply.reason))
}

test("an idle chat refreshes dependent speed after a model pick", posixOnly, async (t) => {
  const server = await connect(t, (chat) => {
    setSession(chat, { sidebarState: "idle", workingStartedAt: undefined })
    const answer = chat.detail.items.at(-1)
    Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
    mirrorTranscript(chat.detail)
    select(chat, "speed", "fast")
  })
  const before = await snapshot(server.client)
  assert.equal(before.model.current, "gpt-5.4")
  assert.equal(parameter(before, "speed").current, "fast")
  const request = pick(before, "model", "gpt-5.3-codex")
  const after = await change(server, request)
  assert.equal(after.model.current, request.value)
  assert.equal(parameter(after, "speed").current, "standard")

  assertFailure(await server.client.config(pick(before, "effort", "medium")))
  assert.equal(server.writes().length, 1)
})

test("a working chat keeps provider IDs and lists effort first", posixOnly, async (t) => {
  const server = await connect(t, (chat) => {
    const options = fields(chat)
    options.find((field) => field.id === "model").id = "engine"
    options.find((field) => field.id === "effort").id = "budget"
    options.find((field) => field.id === "speed").id = "tier"
    const style = option("style", "model_config", "brief", "full")
    style.name = "Response style"
    style.options.find((choice) => choice.value === "full").name = "Detailed"
    options.unshift(style)
    const selections = options.map(({ id, currentValue }) => [id, currentValue])
    setSession(chat, { configSelections: Object.fromEntries(selections) })
  })
  const config = await snapshot(server.client)
  assert.equal(config.model.field, "engine")
  assert.equal(config.model.current, "gpt-5.4")
  assert.equal(config.parameters[0].field, "budget")
  assert.equal(config.parameters[0].current, "high")
  assert.equal(parameter(config, "tier").speed, true)
  const style = parameter(config, "style")
  assert.equal(style.name, "Response style")
  assert.equal(style.current, "brief")
  assert.equal(style.options.find((choice) => choice.id === "full")?.name, "Detailed")
  const after = await change(server, pick(config, "style", "full"))
  assert.equal(parameter(after, "style").current, "full")
})

for (const [field, current, value] of [
  ["effort", "high", "medium"],
  ["speed", "standard", "fast"]
]) {
  test("changing " + field + " posts only that setting", posixOnly, async (t) => {
    const server = await connect(t)
    const before = await snapshot(server.client)
    assert.equal(parameter(before, field).current, current)
    const after = await change(server, pick(before, field, value))
    assert.equal(parameter(after, field).current, value)
  })
}

test("read-only chat uses only GET and has no config action", posixOnly, async (t) => {
  const server = await configServer(t)
  const reader = await managedClient(server.home, "read-only")
  t.after(() => reader.close())
  const page = await reader.open(sessionId)
  assert.equal(page.ok, true)
  assert.equal(page.config, undefined)
  assert.equal(reader.config, undefined)
  assert.ok(server.requests.includes("GET " + sessionPath))
  assert.ok(server.requests.every((request) => request.startsWith("GET ")))
})

test("unchanged and invalid choices never write", posixOnly, async (t) => {
  const server = await connect(t)
  const { client } = server
  const before = await snapshot(client)
  await client.config(pick(before, "speed", "standard"))
  assert.deepEqual(server.writes(), [])

  for (const invalid of [
    { field: "unknown" },
    { value: "medium" },
    { value: 1 },
    { session: messageId },
    { ticket: messageId }
  ]) {
    const request = pick(await snapshot(client), "speed", "fast")
    assertFailure(await client.config({ ...request, ...invalid }))
    assert.deepEqual(server.writes(), [], JSON.stringify(invalid))
  }
})

test("concurrent and later uses of one ticket produce one POST", posixOnly, async (t) => {
  const { client, writes } = await connect(t)
  const request = pick(await snapshot(client), "effort", "medium")
  const replies = await Promise.all([client.config({ ...request }), client.config({ ...request })])
  const results = replies.map((reply) => reply.ok)
  assert.equal(results.filter(Boolean).length, 1)
  assertFailure(await client.config(request))
  assert.deepEqual(writes(), ["POST " + sessionPath + "/config"])
})

test("a withdrawn choice cannot be applied from an open picker", posixOnly, async (t) => {
  const server = await connect(t)
  const request = pick(await snapshot(server.client), "speed", "fast")
  const speed = fields(server).find((field) => field.id === request.field)
  speed.options = speed.options.filter((choice) => choice.value !== request.value)
  speed.options.push({ value: "turbo", name: "Turbo" })
  assertFailure(await server.client.config(request))
  const fresh = parameter(await snapshot(server.client), "speed")
  assert.ok(fresh.options.some((choice) => choice.id === "turbo"))
  assert.ok(!fresh.options.some((choice) => choice.id === request.value))
  assert.deepEqual(server.writes(), [])
})

function onNextSnapshot({ pages, navigation, detail }, replace) {
  const sources = [
    ["/v1/navigation", navigation],
    [sessionPath, detail]
  ]
  for (const [path, source] of sources) {
    pages.set(path, {
      toJSON() {
        for (const [key, page] of sources) pages.set(key, page)
        replace()
        return source
      }
    })
  }
}

for (const [identity, replace] of [
  ["account", (server) => setSession(server, { harnessAccountId: "other-account" })],
  ["agent", (server) => setSession(server, { agentSessionId: "other-thread" })],
  ["checkout", (server) => (server.navigation.checkouts[0].createdAt = later)]
]) {
  test("changing the " + identity + " during a pick prevents a write", posixOnly, async (t) => {
    const server = await connect(t)
    const request = pick(await snapshot(server.client), "effort", "medium")
    const changeIdentity = t.mock.fn(() => replace(server))
    onNextSnapshot(server, changeIdentity)
    assertFailure(await server.client.config(request))
    assert.equal(changeIdentity.mock.callCount(), 1)
    assert.deepEqual(server.writes(), [])
  })
}

test(
  "a model change adopts the server's replacement effort and drops unavailable speed",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    const before = await snapshot(server.client)
    server.configure((_body, _context, apply) => {
      const receipt = apply()
      const options = fields(server)
      const effort = options.find((field) => field.id === "effort")
      select(server, "effort", "medium")
      effort.options = [
        { value: "medium", name: "Medium" },
        { value: "low", name: "Low" }
      ]
      options.splice(
        options.findIndex((field) => field.id === "speed"),
        1
      )
      const { model, effort: level } = server.detail.session.configSelections
      setSession(server, { configSelections: { model, effort: level } })
      receipt.body.configOptions = structuredClone(options)
      return receipt
    })
    const after = await change(server, pick(before, "model", "gpt-5.3-codex"))
    assert.equal(after.model.current, "gpt-5.3-codex")
    assert.deepEqual(
      after.parameters.map((row) => [row.field, row.current]),
      [["effort", "medium"]]
    )
    assert.deepEqual(
      after.parameters[0].options.map((row) => row.id),
      ["medium", "low"]
    )
  }
)

test(
  "retained Codex speed stays bound while a new model lacks a speed control",
  posixOnly,
  async (t) => {
    const server = await connect(t)
    fields(server).pop()
    const before = await server.client.open(sessionId)
    assert.ok(before.queue_ticket)
    assert.deepEqual(
      before.config.parameters.map((row) => row.field),
      ["effort"]
    )
    const request = pick(before.config, "effort", "medium")
    const saved = { ...server.detail.session.configSelections, speed: "fast" }
    setSession(server, { configSelections: saved })
    assertFailure(await server.client.config(request))
    assert.deepEqual(server.writes(), [])
    const fresh = await snapshot(server.client)
    assert.notEqual(fresh.ticket, before.config.ticket)
    fields(server)[1].options[1].disabled = true
    assertFailure(await server.client.config(pick(fresh, "effort", "medium")))
    assert.deepEqual(server.writes(), [])
    setSession(server, { configSelections: { ...saved, speed: "unknown" } })
    const invalid = await server.client.open(sessionId)
    assert.equal(invalid.config, undefined)
    assert.equal(invalid.queue_ticket, undefined)
  }
)

for (const issue of [
  "no options",
  "different value",
  "lost",
  "unconfirmed",
  "hidden pick",
  "another session",
  "partial update",
  "rejected"
]) {
  test("does not repeat a config update with " + issue, posixOnly, async (t) => {
    const server = await connect(t)
    const request = pick(await snapshot(server.client), "model", "gpt-5.3-codex")
    server.configure((_body, _context, apply) => {
      if (issue === "rejected") return { status: 422, body: { error: "unavailable" } }
      if (issue === "unconfirmed")
        return {
          status: 202,
          body: { configId: "model", configOptions: [{ id: "model", currentValue: request.value }] }
        }
      const result = apply()
      if (issue === "lost") return { disconnect: true }
      if (issue === "hidden pick") result.body.configOptions[0].hidden = true
      else if (issue === "another session") server.updates[0].sessionId = "another"
      else if (issue === "partial update") server.updates[0].partial = true
      else if (issue === "no options") result.body.configOptions = []
      else result.body.configOptions[0].currentValue = "different"
      return result
    })
    const response = await server.client.config(request)
    assertFailure(response)
    assert.equal(response.reason, issue === "rejected" ? "rejected" : "unknown")
    assertFailure(await server.client.config(request))
    assert.equal(server.picks.length, 1)
  })
}

test("chat choices exclude hidden groups, ambiguous values and non-public labels", () => {
  const model = option("model", "model", "opus[1m]", "openai-codex/gpt-6")
  model.options.push(
    { value: "private-choice", name: "Secret", _meta: { visibility: "private" } },
    { group: "Hidden", hidden: true, options: [{ value: "private-group", name: "Secret" }] },
    { value: "external", name: "[Label](https://example.test)" },
    { value: "duplicate", name: "One" },
    { value: "duplicate", name: "Two" }
  )
  const level = option("effort", "thought_level", "high", "low")
  level.options.pop()
  const update = { sessionUpdate: "config_option_update", configOptions: [model, level] }
  const session = {
    id: sessionId,
    harnessId: "codex",
    configSelections: { model: model.currentValue }
  }
  const page = { session, stateUpdates: [update] }
  const choices = chatOptions(page)
  assert.deepEqual(
    choices.model.options.map((item) => item.id),
    ["opus[1m]", "openai-codex/gpt-6"]
  )
  assert.deepEqual(choices.parameters[0].options, [{ id: "high", name: "high" }])
  assert.equal(chatOptions({ session, stateUpdates: [] }), undefined)
  assert.equal(
    chatOptions({ session, stateUpdates: [{ ...update, sessionId: "foreign" }] }),
    undefined
  )
  assert.equal(chatOptions({ session, stateUpdates: [{ ...update, hidden: true }] }), undefined)
  model.options[0].disabled = true
  assert.equal(chatOptions(page), undefined)
})

test(
  "Persistent mode follows verified thought levels and uses the model settings action",
  posixOnly,
  async (t) => {
    const server = await connect(t, (chat) => {
      const options = fields(chat)
      options
        .find((field) => field.id === "effort")
        .options.push({ value: "persistent", name: "Persistent" })
      options.push(option("style", "model_config", "auto", "persistent"))
    })
    const before = await snapshot(server.client)
    assert.equal(parameter(before, "style").persistent, undefined)
    assert.equal(parameter(before, "effort").persistent, true)
    const after = await change(server, pick(before, "effort", "persistent"))
    assert.equal(parameter(after, "effort").current, "persistent")
    assert.equal(parameter(after, "effort").persistent, true)
  }
)
