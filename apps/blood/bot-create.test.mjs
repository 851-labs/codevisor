import assert from "node:assert/strict"
import { test } from "node:test"

import { botCreation } from "./bot-create.mjs"
import { projectBots } from "./bot-roster.mjs"
import { botDirectory } from "./bots.mjs"

const key = "d5bd95c7-9e75-4e7d-9fac-d74138318ae8"
const other = "c609ebb4-c714-4e42-bf2d-e7be697e0172"
const name = "ليلى 👩🏽‍💻 e\u0301 鳥"
const mascot = { color: "mint", hat: "beanie", hatColor: "red", eyewear: "none" }
const config = { engine: "model-a", reasoning: "high", speed: "fast", theme: "default" }

test("creates one local bot with the reader ID, exact selections and no repositories", async () => {
  const f = fixture()
  const route = await f.create()
  assert.deepEqual(f.calls, ["prepare", "bots", "navigation", "POST bots", "bots", "navigation"])
  assert.deepEqual(f.writes, [
    {
      id: key,
      name,
      mascot,
      symbolName: "sparkles",
      harnessId: "codex",
      configSelections: config,
      projectIds: []
    }
  ])
  assert.deepEqual(route, projectBots(f.info, f.after.navigation, f.after.bots).routes.get(key))
  assert.equal(route.machine, "mac")
  assert.ok(Object.isFrozen(route))

  f.calls.length = 0
  assert.deepEqual(await f.create(), route)
  assert.deepEqual(f.calls, ["bots", "navigation"])
  f.after.navigation.workspaces[0].createdAt = "replacement"
  await fails(f.create(), true)
  assert.equal(f.writes.length, 1)
})

test("accepts the display limit and omitted auto colors in either direction", async () => {
  const f = fixture()
  const boundary = "🌿".repeat(128)
  f.request.name = " " + boundary + " "
  f.request.mascot = { ...mascot, eyewearColor: "auto" }
  f.request.effort = ""
  f.request.parameters = []
  f.receipt.name = boundary
  f.after.bots[0].name = boundary
  delete f.after.bots[0].mascot.eyewearColor
  assert.equal((await f.create()).id, key)
  assert.equal(f.writes[0].name, boundary)
})

test("a read-only or nonlocal editor does no preparation or transport work", async () => {
  for (const options of [
    { readOnly: true },
    { kind: "remote" },
    { machineId: "" },
    { id: "bad/server" }
  ]) {
    const f = fixture(options)
    await fails(f.create())
    assert.deepEqual(f.calls, [])
  }
})

test("only canonical lowercase v4 editor IDs may reach preparation", async () => {
  const f = fixture()
  const wrongVersion = key.replace("-4", "-1")
  const wrongVariant = key.replace("-9fac", "-7fac")
  for (const id of [null, key.toUpperCase(), wrongVersion, wrongVariant, "bot"]) {
    await fails(f.create(id))
  }
  assert.deepEqual(f.calls, [])
})

test("rejects blank, malformed, oversize and private names before preparing", async () => {
  const f = fixture()
  for (const invalid of [
    null,
    "   ",
    "\u200b\u200d",
    "a\nb",
    "a\u202eb",
    "\ud800",
    "a".repeat(257),
    "x".repeat(255) + "🌿",
    "https://example.invalid",
    "/private/data",
    "Bearer secret",
    "<codevisor-secret>",
    key
  ]) {
    f.request.name = invalid
    await fails(f.create())
  }
  assert.deepEqual(f.calls, [])
})

test("only editor choices can enter the preparation callback", async () => {
  const f = fixture()
  for (const extra of [
    { id: key },
    { runner: "remote" },
    { harnessAccountId: "other" },
    { projectIds: ["project"] },
    { configSelections: config },
    { mascot: { ...mascot, path: "custom" } },
    { effort: null },
    { parameters: {} },
    { parameters: [{ field: "speed", value: "fast", account: "other" }] }
  ]) {
    await fails(f.create(key, { ...f.request, ...extra }))
  }
  assert.deepEqual(f.calls, [])
})

test("failed preparation leaks no details, consumes no write and permits correction", async () => {
  const f = fixture()
  f.prepare = async () => {
    throw Object.assign(new Error("private account"), { pending: true })
  }
  await fails(f.create())
  f.prepare = async () => ({ mascot, configSelections: { ...config, speed: "slow" } })
  await fails(f.create())
  f.prepare = async () => ({ mascot: { ...mascot, hat: "none" }, configSelections: config })
  await fails(f.create())
  assert.deepEqual(f.calls, [])
  delete f.prepare
  assert.equal((await f.create()).id, key)
})

test("a partial snapshot or full roster cannot authorize a write", async () => {
  for (const patch of [
    { bots: {} },
    { bots: [null] },
    { bots: Array.from({ length: 128 }, (_, i) => ({ id: "bot-" + i })) },
    { navigation: { projects: [], sessions: [] } },
    { navigation: { ...emptyNavigation(), deleted: [] } }
  ]) {
    const f = fixture()
    Object.assign(f.before, patch)
    await fails(f.create())
    assert.equal(f.writes.length, 0)
  }
})

test("a preexisting ID stays stale even when the row disappears", async () => {
  for (const id of [key, key.toUpperCase()]) {
    const f = fixture()
    f.before.bots.push({ ...f.receipt, id })
    await fails(f.create())
    f.before.bots.length = 0
    await fails(f.create())
    assert.equal(f.writes.length, 0)
  }
})

test("the create echo and the fresh bot must independently match the entire request", async () => {
  for (const change of [
    { id: other },
    { serverId: "remote" },
    { name: "Other" },
    { symbolName: "brain" },
    { mascot: { ...mascot, hatColor: "auto" } },
    { mascot: { ...mascot, eyewearColor: "red" } },
    { harnessId: "other" },
    { configSelections: { ...config, theme: "other" } },
    { configSelections: undefined },
    { projects: [{ projectId: "repo" }] },
    { projects: undefined },
    { isArchived: true },
    { archivedAt: "later" },
    { projectId: "replacement" },
    { workspaceId: "replacement" },
    { sessionId: "replacement" },
    { rootPath: "/other" },
    { createdAt: "replacement" }
  ]) {
    for (const source of ["receipt", "roster"]) {
      const f = fixture()
      const row = source === "receipt" ? f.receipt : f.after.bots[0]
      Object.assign(row, change)
      await fails(f.create(), true)
      await fails(f.create(), true)
      assert.equal(f.writes.length, 1)
    }
  }
})

test("a matching receipt cannot claim stale, ambiguous or inconsistent homes", async () => {
  for (const alter of [
    (f) => f.before.navigation.sessions.push({ id: "SESSION" }),
    (f) => f.after.bots.push({ ...f.receipt, id: key.toUpperCase() }),
    (f) => f.after.bots.push({ ...f.receipt, id: other }),
    (f) => (f.after.navigation.eventCursor = 1),
    (f) => (f.after.navigation.projects[0].isBot = false),
    (f) => (f.after.navigation.workspaces[0].mainSessionId = "other"),
    (f) => (f.after.navigation.sessions[0].harnessId = "other"),
    (f) => (f.after.navigation.sessions[0].configSelections = {})
  ]) {
    const f = fixture()
    alter(f)
    await fails(f.create(), true)
    assert.equal(f.writes.length, 1)
  }
})

test("a lost receipt is recovered immediately only from an exact fresh bot", async () => {
  const f = fixture()
  f.error = new Error("private transport failure")
  assert.equal((await f.create()).session, "session")
  assert.deepEqual(f.calls.slice(-3), ["POST bots", "bots", "navigation"])

  const mismatch = fixture()
  mismatch.error = f.error
  mismatch.after.bots[0].name = "other"
  await fails(mismatch.create(), true)
})

test("a server rejection cannot be turned into success by an unrelated matching row", async () => {
  const f = fixture()
  f.error = Object.assign(new Error("private rejection"), { status: 422 })
  await fails(f.create())
  await fails(f.create())
  assert.equal(f.writes.length, 1)
})

test("a known rejection permits a corrected name only after fresh identity checks", async () => {
  const f = fixture()
  const saved = f.after
  f.error = Object.assign(new Error("invalid request"), { status: 422 })
  await fails(f.create())
  f.after = f.before
  f.request.name = "Fern"
  f.error = undefined
  f.receipt.name = "Fern"
  saved.bots[0].name = "Fern"
  f.onPost = () => {
    f.after = saved
  }
  assert.equal((await f.create()).session, "session")
  assert.equal(f.writes.length, 2)
  assert.equal(f.writes[1].name, "Fern")
})

test("explicit retries use only GET and cannot change the editor intent", async () => {
  const f = fixture()
  const saved = f.after
  f.after = { bots: [], navigation: emptyNavigation() }
  f.error = Object.assign(new Error("private failure"), { status: 503 })
  await fails(f.create(), true)
  f.calls.length = 0
  await fails(f.create(other), true)
  await fails(f.create(key, { ...f.request, name: "Renamed" }), true)
  await fails(f.create(key, { ...f.request, parameters: [] }), true)
  assert.deepEqual(f.calls, [])
  await fails(f.create(), true)
  f.after = saved
  assert.equal((await f.create()).id, key)
  assert.deepEqual(f.calls, ["bots", "navigation", "bots", "navigation"])
  assert.equal(f.writes.length, 1)
})

test("a valid receipt binds later recovery even when the first roster is invalid", async () => {
  const f = fixture()
  f.after.bots = undefined
  await fails(f.create(), true)
  f.after.bots = [{ ...f.receipt, createdAt: "different" }]
  await fails(f.create(), true)
  f.after.bots = [f.receipt]
  assert.equal((await f.create()).id, key)
  assert.equal(f.writes.length, 1)
})

test("a dropped receipt binds the first matching bot even if navigation fails", async () => {
  const f = fixture()
  f.error = new Error("lost receipt")
  const navigation = f.after.navigation
  f.after.navigation = new Error("private navigation failure")
  await fails(f.create(), true)
  f.after.navigation = navigation
  f.after.bots[0].createdAt = "replacement"
  await fails(f.create(), true)
  assert.equal(f.writes.length, 1)
})

test("a later lookup cannot accept a changed session account", async () => {
  const f = fixture()
  const session = f.after.navigation.sessions[0]
  session.harnessAccountId = "first"
  assert.equal((await f.create()).id, key)
  session.harnessAccountId = "second"
  await fails(f.create(), true)
  assert.equal(f.writes.length, 1)
})

test("a changed server before POST or machine during POST never yields a route", async () => {
  const before = fixture()
  before.prepare = async () => {
    before.info.id = "other"
    return { mascot, configSelections: config }
  }
  await fails(before.create())
  assert.equal(before.writes.length, 0)

  const during = fixture()
  during.onPost = () => {
    during.info.machineId = "other"
  }
  await fails(during.create(), true)
  await fails(during.create(), true)
  assert.equal(during.writes.length, 1)
})

test("the editor locks before preparation and snapshots choices across awaits", async () => {
  const f = fixture()
  const release = Promise.withResolvers()
  const original = structuredClone(f.request)
  f.prepare = async (input) => {
    await release.promise
    assert.deepEqual(input, original)
    return { mascot: input.mascot, configSelections: config }
  }
  const first = f.create()
  f.request.mascot.hat = "none"
  try {
    await fails(f.create(other))
    assert.deepEqual(f.calls, [])
  } finally {
    release.resolve()
  }
  assert.equal((await first).id, key)
  assert.deepEqual(f.writes[0].mascot, mascot)
})

test("overlapping calls cannot submit or mutate a pending creation", async () => {
  const f = fixture()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  f.onPost = () => {
    entered.resolve()
    return release.promise
  }
  const original = structuredClone(f.request)
  const first = f.create()
  await entered.promise
  try {
    await fails(f.create(), true)
    f.request.parameters[0].value = "slow"
    await fails(f.create(other), true)
  } finally {
    release.resolve()
  }
  const route = await first
  await fails(f.create(), true)
  assert.deepEqual(await f.create(key, original), route)
  assert.equal(f.writes.length, 1)
})

async function fails(result, pending = false) {
  await assert.rejects(result, (error) => {
    assert.equal(error.constructor, Error)
    assert.equal(error.message, "Could not verify bot creation")
    assert.equal(error.pending === true, pending)
    assert.equal(error.cause, undefined)
    return true
  })
}

function emptyNavigation() {
  return { eventCursor: 2, projects: [], workspaces: [], sessions: [], panes: [] }
}

function fixture({ readOnly, ...identity } = {}) {
  const info = { kind: "local", id: "server", machineId: "mac", ...identity }
  const request = {
    name: "  " + name + "  ",
    mascot: { ...mascot },
    harness: "codex",
    model: "model-a",
    effort: "high",
    parameters: [{ field: "speed", value: "fast" }]
  }
  const receipt = {
    id: key,
    serverId: "server",
    name,
    symbolName: "sparkles",
    mascot: { ...mascot, eyewearColor: "auto" },
    harnessId: "codex",
    configSelections: { ...config },
    projectId: "project",
    workspaceId: "workspace",
    sessionId: "session",
    rootPath: "/bots/home",
    projects: [],
    isArchived: false,
    createdAt: "bot-created"
  }
  const calls = []
  const writes = []
  const f = {
    info,
    request,
    receipt,
    calls,
    writes,
    before: { bots: [], navigation: emptyNavigation() },
    after: { bots: [structuredClone(receipt)], navigation: home() },
    create(id = key, input = request) {
      return controller.create(id, input, f.prepare ?? prepare)
    }
  }

  async function prepare() {
    calls.push("prepare")
    return { configSelections: { ...config }, mascot: { ...mascot } }
  }

  async function get(path) {
    calls.push(path)
    const listing = writes.length ? f.after : f.before
    if (listing[path] instanceof Error) throw listing[path]
    return structuredClone(listing[path])
  }

  async function post(path, body) {
    calls.push("POST " + path)
    writes.push(body)
    await f.onPost?.()
    if (f.error) throw f.error
    return f.receipt
  }

  const controller = botCreation({ info, get, post: readOnly ? undefined : post })
  const directory = botDirectory(info, get)
  f.open = (target) => directory.created(target, controller.verify)
  return f
}

test("opening a new bot rechecks the account and model on the exact directory snapshot", async () => {
  const f = fixture()
  const [session] = f.after.navigation.sessions
  session.harnessAccountId = "team"
  const route = await f.create()
  session.harnessAccountId = "personal"
  await assert.rejects(f.open(route))
  session.harnessAccountId = "team"
  session.configSelections = { ...config, engine: "different" }
  await assert.rejects(f.open(route))
  session.configSelections = config
  assert.equal((await f.open(route)).selected_bot, route.id)
  assert.equal(f.writes.length, 1)
})

function home() {
  const owner = { serverId: "server", projectId: "project" }
  return {
    eventCursor: 3,
    projects: [{ id: "project", isBot: true, createdAt: "project-created" }],
    workspaces: [
      {
        ...owner,
        id: "workspace",
        mainSessionId: "session",
        isArchived: false,
        createdAt: "workspace-created"
      }
    ],
    sessions: [
      {
        ...owner,
        id: "session",
        workspaceId: "workspace",
        harnessId: "codex",
        configSelections: { ...config },
        createdAt: "session-created"
      }
    ]
  }
}
