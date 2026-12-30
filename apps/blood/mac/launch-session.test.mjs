import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { messageId, option, sessionId as existingSessionId } from "../delivery-fixture.mjs"
import { addSide } from "../launch-fixture.mjs"
import { opening } from "../reader.mjs"
import { fetch as loopbackFetch } from "./loopback.mjs"
import { managedServer } from "./managed-fixture.mjs"
import { localSession } from "./session.mjs"

const managed = { skip: process.platform === "win32", timeout: 60_000 }
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const create = "POST /v1/workspaces"
const discover = "GET /v1/capabilities"
const providerRequest = /\/v1\/(capabilities|harnesses|sandbox-profiles)/
const account = "local-account"
const choice = { harness: "codex", model: "gpt-5.4", project: "project", workspace: "" }
const parameters = "@parameters:" + JSON.stringify(choice)
const draft = {
  ...choice,
  run_location: "projectDirectory",
  effort: "high",
  parameters: [{ field: "speed", value: "fast" }],
  text: "Review the sidebar\nCheck keyboard navigation too.",
  files: [],
  retry: false
}

test("read-only New Chat refuses discovery and a forged launch", managed, async (t) => {
  const f = await connect(t, "read-only")
  assert.equal(f.navigation.launch, undefined)
  assert.equal(f.callbacks.start, undefined)
  assert.equal(f.navigation.new_chat_defaults, undefined)
  assert.equal(f.callbacks.defaults, undefined)

  await assert.rejects(f.open("@models-refresh"))
  await assert.rejects(f.open("@models"))
  await assert.rejects(f.open(parameters))
  assert.deepEqual(await f.launch({ ticket: messageId }), { route: "@launch", ok: false })
  assert.deepEqual(probes(f), [])
  assert.deepEqual(writes(f), [])
})

test("the picker discovers models on demand and offers Fast by model", managed, async (t) => {
  const f = await connect(t, "interactive")
  assert.equal((await f.open(existingSessionId)).route, existingSessionId)
  assert.deepEqual(probes(f), [])

  const initial = await catalog(t, f, "@models")
  assert.deepEqual(probes(f), [discover])
  assert.equal(initial.id, choice.harness)
  assert.equal(initial.configured, "gpt-5.3-codex")
  assert.ok(initial.models.some((model) => model.id === choice.model))
  assert.deepEqual(initial.parameters ?? [], [])

  const selected = await catalog(t, f, parameters)
  assert.equal(selected.id, choice.harness)
  assert.equal(selected.configured, choice.model)
  assert.equal(selected.effort, draft.effort)
  const speed = selected.parameters.find((field) => field.field === "speed")
  assert.equal(speed.current, "standard")
  assert.ok(speed.options.some((entry) => entry.id === "fast"))
  assert.deepEqual(writes(f), [])
})

test("retrying a configured project launch never duplicates the prompt", managed, async (t) => {
  const f = await configured(t)
  const start = f.requests.length
  const reply = await f.launch()
  assert.equal(reply.route, "@launch")
  assert.equal(reply.ok, true)
  assert.equal(reply.delivery, "accepted")
  assert.equal(reply.ticket, f.navigation.launch)
  assert.match(reply.next, uuid)
  assert.notEqual(reply.next, reply.ticket)
  assert.equal(f.prompts.length, 1)

  const beforeCreation = f.requests.slice(start, f.requests.indexOf(create))
  assert.ok(beforeCreation.includes(f.confirmation))
  const [{ workspace, session, pane }] = f.creations
  assert.equal(workspace.projectId, choice.project)
  assert.equal(workspace.rootDirectory, f.root)
  assert.equal(session.projectId, choice.project)
  assert.equal(session.workspaceId, workspace.id)
  assert.equal(session.harnessId, choice.harness)
  assert.equal(session.harnessAccountId, account)
  assert.equal(session.deferAgentSession, true)
  assert.deepEqual(session.configSelections, { model: "gpt-5.4", effort: "high", speed: "fast" })
  assert.deepEqual(pane, { id: session.id, title: "Review the sidebar" })
  assert.equal(reply.workspace.id, workspace.id)
  assert.equal(reply.workspace.home.id, session.id)
  assert.equal(reply.workspace.home.harness, choice.harness)
  assert.notEqual(session.id, existingSessionId)

  const chat = await f.open(reply.workspace.home.id)
  assert.equal(chat.route, session.id)
  assert.equal(chat.model, choice.model)
  assert.deepEqual(await f.launch({ retry: true }), reply)
  assert.deepEqual(writes(f), [create, "POST /v1/sessions/" + session.id + "/prompt"])

  const [{ clientActionId, ...prompt }] = f.prompts
  assert.match(clientActionId, uuid)
  assert.notEqual(clientActionId, reply.ticket)
  assert.deepEqual(prompt, { text: draft.text, messageId: reply.ticket, delivery: "queue" })
})

for (const [owner, replace] of [
  ["managed service", (pages) => Object.assign(pages.get("/v1/health"), { serviceManaged: false })],
  [
    "project registration",
    (pages) => Object.assign(pages.get("/v1/projects")[0].locations[0], { id: "other" })
  ]
]) {
  test("a changed " + owner + " after discovery blocks creation", managed, async (t) => {
    const f = await configured(t)
    const before = probes(f)
    replace(f.pages)

    const reply = await f.launch()
    assert.equal(reply.delivery, "blocked")
    assert.equal(reply.reason, "project")
    assert.deepEqual(probes(f), before)
    assert.deepEqual(writes(f), [])
  })
}

test("a replacement machine cannot confirm creation or receive a retry", managed, async (t) => {
  const f = await configured(t, ({ info }) => {
    info.machineId = "replacement"
  })

  const reply = await f.launch()
  assert.equal(reply.delivery, "unknown")
  assert.equal(reply.reason, "workspace")
  assert.equal(reply.next, undefined)
  assert.deepEqual(await f.launch({ retry: true }), reply)
  assert.deepEqual(writes(f), [create])
})

test("a reassigned pane in fresh navigation blocks the new chat", managed, async (t) => {
  const f = await configured(t, ({ pages }) => {
    const { panes, workspaces } = pages.get("/v1/navigation")
    panes.at(-1).workspaceId = workspaces[0].id
  })

  const reply = await f.launch()
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.reason, "open")
  assert.equal(reply.workspace, undefined)
  assert.deepEqual(writes(f), [create])
})

test("the final session read blocks a prompt after an account change", managed, async (t) => {
  const f = await configured(t, ({ path, pages, routes }) => {
    const page = pages.get(path)
    pages.delete(path)
    routes["GET " + path] = () => {
      pages.set(path, { ...page, session: { ...page.session, harnessAccountId: "other" } })
      return { status: 200, body: page }
    }
  })

  const reply = await f.launch()
  assert.equal(reply.delivery, "blocked")
  assert.equal(reply.workspace.home.id, f.creations[0].session.id)
  const detail = "GET /v1/sessions/" + reply.workspace.home.id
  const reads = f.requests.filter((route) => route === detail)
  assert.ok(reads.length >= 2)
  assert.deepEqual(writes(f), [create])
})

async function configured(t, onCreate) {
  const f = await connect(t, "interactive", onCreate)
  await catalog(t, f, "@models")
  const selected = await catalog(t, f, parameters)
  assert.equal(selected.configured, choice.model)
  return f
}

async function catalog(t, { open }, route) {
  const reply = await readModel(t, { open }, route)
  assert.equal(reply.ok, true)
  assert.equal(reply.catalog.length, 1)
  return reply.catalog[0]
}

async function readModel(t, { open }, route) {
  const start = route === "@models" ? "@models-refresh" : route
  let reply = await open(start)
  assert.equal(reply.route, start)
  assert.equal(reply.waiting, true)
  while (reply.waiting) {
    await setImmediate(undefined, { signal: t.signal })
    reply = await open(route)
  }
  assert.equal(reply.route, route)
  return reply
}

async function connect(t, mode, onCreate) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { pages } = server
  pages.set("/v1/projects", pages.get("/v1/navigation").projects)
  const confirmation = installCapabilities(server, routes)
  const creations = []
  routes[create] = (body, { navigation, info }) => {
    creations.push(body)
    const receipt = createChat(navigation, body)
    const path = publishChat(server, routes, receipt)
    const response = structuredClone(receipt.response)
    onCreate?.({ path, pages, routes, info })
    return { status: 201, body: response }
  }

  t.mock.method(globalThis, "fetch", loopbackFetch)
  const aliases = { fileNames: {}, fileExtensions: {} }
  const art = { harnesses: [], artwork: [], aliases, icons: {} }
  const { input, open, callbacks } = await localSession(server.home, mode, art)
  t.after(() => callbacks.close())
  const { navigation } = JSON.parse(input)
  assert.equal(navigation.connection, mode)
  const project = navigation.projects.find((row) => row.id === choice.project)
  assert.ok(project && !project.unavailable)
  if (mode === "interactive") assert.match(navigation.launch, uuid)

  function launch(fields) {
    const request = { ...draft, ticket: navigation.launch, ...fields }
    return opening("@launch:" + JSON.stringify(request), callbacks.start)
  }
  async function reopen() {
    const next = await localSession(server.home, mode, art)
    t.after(() => next.callbacks.close())
    return { ...next, navigation: JSON.parse(next.input).navigation }
  }
  return { ...server, navigation, callbacks, open, launch, creations, confirmation, routes, reopen }
}

function installCapabilities({ root, pages }, routes) {
  const scope = { cwd: root, harnessId: choice.harness }
  const selected = { ...scope, "config.model": choice.model }
  const confirmed = { ...selected, "config.effort": "high", "config.speed": "fast" }
  const route = (query) => discover + "?" + new URLSearchParams(query)
  const model = option("model", "model", "gpt-5.3-codex", choice.model)
  const effort = option("effort", "thought_level", "high", "medium")
  const speed = option("speed", "speed", "standard", "fast")
  const chosen = { ...model, currentValue: choice.model }

  pages.delete("/v1/capabilities")
  routes[discover] = capabilities(model, effort)
  routes[route(scope)] = capabilities(model, effort)
  routes[route(selected)] = capabilities(chosen, effort, speed)
  routes[route(confirmed)] = capabilities(chosen, effort, { ...speed, currentValue: "fast" })
  return route(confirmed)
}

function capabilities(...configOptions) {
  const harness = {
    id: choice.harness,
    name: "Codex",
    enabled: true,
    readiness: { state: "ready" },
    auth: { activeAccountId: account }
  }
  return () => ({ status: 200, body: { harnesses: [{ harness, configOptions }] } })
}

function createChat(navigation, body) {
  const { response, page } = addSide(navigation, { ...body.session, createdBy: "user" })
  response.workspace = { ...body.workspace, ...response.workspace }
  navigation.workspaces.push(response.workspace)
  return { response, page }
}

function publishChat({ pages, prompts }, routes, { response, page }) {
  const sessionId = response.session.id
  const path = "/v1/sessions/" + sessionId
  pages.set(path, page)
  pages.set(path + "/queue", [])
  routes["POST " + path + "/prompt"] = (prompt) => {
    prompts.push(prompt)
    return {
      status: 202,
      body: { accepted: true, sessionId, queueItemId: prompt.messageId, delivered: "sent" }
    }
  }
  return path
}

function probes({ requests }) {
  return requests.filter((request) => providerRequest.test(request))
}

function writes({ requests }) {
  return requests.filter((request) => !request.startsWith("GET "))
}

const modelChoice = {
  kind: "model",
  harness: choice.harness,
  model: choice.model,
  project: choice.project,
  field: "",
  value: ""
}

async function remember(f, selection, ok = true) {
  const line = "@defaults:" + JSON.stringify(selection)
  assert.deepEqual(await f.callbacks.defaults(line), { route: "@defaults", ok })
}

function replaceAccount(f, filter) {
  for (const [route, handler] of Object.entries(f.routes)) {
    if (!route.startsWith(discover) || !filter(route)) continue
    f.routes[route] = () => {
      const response = structuredClone(handler())
      response.body.harnesses[0].harness.auth.activeAccountId = "alternate"
      return response
    }
  }
}

test(
  "New Chat defaults survive reopening and restore only after current discovery",
  managed,
  async (t) => {
    const f = await connect(t, "interactive")
    assert.deepEqual(f.navigation.new_chat_defaults, {
      chosen: false,
      project: "",
      locations: [],
      model: false
    })
    await remember(f, modelChoice, false)
    await remember(f, { project: choice.project, location: "" })
    await catalog(t, f, "@models")
    await remember(f, modelChoice)
    const speed = { ...modelChoice, kind: "parameter", field: "speed", value: "fast" }
    await remember(f, speed, false)
    await catalog(t, f, parameters)
    await remember(f, speed)
    await remember(f, { ...speed, field: "", value: "medium" })
    await remember(f, { ...speed, field: "mode", value: "full" }, false)
    const before = probes(f)
    const next = await f.reopen()
    assert.deepEqual(next.navigation.new_chat_defaults, {
      chosen: true,
      project: choice.project,
      locations: [],
      model: true
    })
    assert.deepEqual(probes(f), before)
    assert.ok(!next.input.includes(account))
    const list = await readModel(t, next, "@models")
    assert.deepEqual(list.preferred_model, { harness: choice.harness, model: choice.model })
    const selected = await readModel(t, next, parameters)
    assert.deepEqual(selected.preferred_options, {
      effort: "medium",
      picks: [{ field: "speed", value: "fast" }]
    })
    await remember(next, { project: "", location: "" })
    const reset = await f.reopen()
    assert.equal(reset.navigation.new_chat_defaults.project, "")
    assert.equal(reset.navigation.new_chat_defaults.chosen, true)
    assert.deepEqual(writes(f), [])
  }
)

test("New Chat defaults do not follow a replacement account", managed, async (t) => {
  const f = await configured(t)
  await remember(f, modelChoice)
  await remember(f, { ...modelChoice, kind: "parameter", field: "speed", value: "fast" })
  replaceAccount(f, () => true)
  const next = await f.reopen()
  const list = await readModel(t, next, "@models")
  assert.equal(list.ok, true)
  assert.equal(list.preferred_model, undefined)
  const selected = await readModel(t, next, parameters)
  assert.equal(selected.ok, true)
  assert.equal(selected.preferred_options, undefined)
  assert.deepEqual(writes(f), [])
})

test("a different project account cannot supply saved model options", managed, async (t) => {
  const f = await connect(t, "interactive")
  await catalog(t, f, "@models")
  replaceAccount(f, (route) => route !== discover)
  assert.equal((await readModel(t, f, parameters)).ok, false)
  await remember(f, { ...modelChoice, kind: "parameter", field: "speed", value: "fast" }, false)
  assert.deepEqual(writes(f), [])
})

test("a change of account after model selection blocks the original launch", managed, async (t) => {
  const f = await configured(t)
  await remember(f, modelChoice)
  replaceAccount(f, () => true)
  const reply = await f.launch()
  assert.equal(reply.delivery, "blocked")
  assert.deepEqual(f.creations, [])
  assert.deepEqual(writes(f), [])
})
