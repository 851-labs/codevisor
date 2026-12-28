import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { botSetup } from "./bot-setup.mjs"

const route = "@bot-form"
const denied = { route, ok: false }
const unconfirmed = { ...denied, reason: "unconfirmed" }
const choice = { harness: "studio", model: "large" }
const plain = {
  color: "sunny",
  hat: "none",
  hat_color: "auto",
  eyewear: "none",
  eyewear_color: "auto"
}
const look = {
  color: "sunny",
  hat: "beanie",
  hat_color: "red",
  eyewear: "goggles",
  eyewear_color: "blue"
}
const request = { ...choice, name: "Fern", look, effort: "high", parameters: [] }
const mascot = {
  color: "sunny",
  hat: "beanie",
  hatColor: "red",
  eyewear: "goggles",
  eyewearColor: "blue"
}
const configSelections = { engine: "large", reasoning: "high" }
const discovery = "capabilities?cwd="
const inspection = discovery + "&harnessId=studio&config.engine=large"
const secret = "Bearer synthetic-private-token"

test("appearance stays available while discovery and selection each load once", async () => {
  const f = fixture()
  const loading = Promise.withResolvers()
  f.discovery = loading.promise
  const { key, artwork, enabled } = await open(f)
  assert.equal(enabled, true)
  assert.deepEqual(artwork.look, plain)
  assert.ok(artwork.portrait.length > 0)
  assert.deepEqual(await f.send("poll", key), waiting(key))
  assert.deepEqual(await f.send("select", key, choice), denied)
  assert.deepEqual(await f.send("reload", key), denied)

  const { artwork: page, ...reply } = await f.send("look", key, { part: "hat", look })
  assert.deepEqual(reply, success(key))
  assert.deepEqual(page.look, look)
  assert.ok(page.figure.length > 0)
  assert.deepEqual(
    page.items.map(({ id }) => id),
    ["none", "beanie"]
  )
  assert.deepEqual(
    page.swatches.map(({ id }) => id),
    ["auto", "red"]
  )
  assert.deepEqual(await f.send("look", key, { part: "outfit", look }), denied)

  loading.resolve(capabilities("small"))
  await catalog(f, key, "small")
  assert.deepEqual(await f.send("poll", key), denied)
  const selecting = Promise.withResolvers()
  f.inspection = selecting.promise
  assert.deepEqual(await f.send("select", key, choice), waiting(key))
  assert.deepEqual(await f.send("poll", key), waiting(key))
  assert.deepEqual(await f.create(key), denied)
  selecting.resolve(capabilities("large"))
  await catalog(f, key, "large")
  assert.deepEqual(await f.send("poll", key), denied)

  assert.deepEqual(await f.send("close", key), success(key))
  assert.deepEqual(await f.send("look", key, { part: "portrait", look }), denied)
  assert.deepEqual(await f.create(key), denied)
  assert.deepEqual(f.reads, ["bot-mascots", discovery, inspection])
  assert.deepEqual(f.writes, [])
})

test("a read-only form offers models but cannot be made live by the caller", async () => {
  const f = fixture({ live: false })
  const { key, enabled } = await open(f)
  assert.equal(enabled, false)
  await select(f, key)
  assert.deepEqual(await f.send("create", key, { request, enabled: true }), denied)
  assert.deepEqual(await f.create(key), denied)
  assert.deepEqual(f.reads, ["bot-mascots", discovery, inspection])
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.targets, [])
})

test("only an explicit create after collecting the selected model can post", async () => {
  const f = fixture()
  const { key } = await open(f)
  await catalog(f, key, "small")
  assert.deepEqual(await f.create(key), denied)
  assert.deepEqual(await f.send("select", key, choice), waiting(key))
  await setImmediate()
  assert.deepEqual(await f.create(key), denied)
  await catalog(f, key, "large")

  assert.deepEqual(await f.send("save", key, { request }), denied)
  assert.deepEqual(await f.send("create", key, { request, extra: secret }), denied)
  assert.deepEqual(await f.create(key, { id: key }), denied)
  assert.deepEqual(await f.create(key, { look: { ...look, svg: secret } }), denied)
  assert.deepEqual(await f.create(key, { name: secret }), denied)
  assert.deepEqual(await f.create(key, { model: "small" }), denied)
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.targets, [])

  assert.deepEqual(await f.create(key), created(key))
  assert.deepEqual(f.writes, [
    {
      path: "bots",
      body: {
        id: key,
        name: "Fern",
        symbolName: "sparkles",
        harnessId: "studio",
        configSelections,
        mascot,
        projectIds: []
      }
    }
  ])
  assert.deepEqual(f.targets, [
    {
      id: key,
      server: "server",
      machine: "mac",
      project: "project",
      workspace: "workspace",
      session: "session",
      botCreated: "bot-created",
      projectCreated: "project-created",
      workspaceCreated: "workspace-created",
      sessionCreated: "session-created",
      state: "active",
      archivedAt: ""
    }
  ])
  assert.deepEqual(await f.create(key), created(key))
  assert.deepEqual(await f.create(key, { name: "Other" }), unconfirmed)
  assert.deepEqual(await f.send("close", key), success(key))
  assert.deepEqual(await f.create(key), denied)
  assert.equal(f.writes.length, 1)
})

test("a session created under another account never opens, even on retry", async () => {
  const f = fixture()
  const key = await ready(f)
  f.onPost = () => {
    f.navigation.sessions[0].harnessAccountId = "other"
  }
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.deepEqual(f.targets, [])
  assert.equal(f.writes.length, 1)
})

test("a changed machine, account or mascot catalog blocks creation", async () => {
  const f = fixture()
  const key = await ready(f)
  f.info.machineId = "another"
  assert.deepEqual(await f.create(key), denied)
  f.info.machineId = "mac"
  f.inspection = capabilities("large", "other")
  assert.deepEqual(await f.create(key), denied)
  f.inspection = capabilities("large")
  f.mascots.hats.pop()
  assert.deepEqual(await f.create(key), denied)
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.targets, [])

  f.mascots = options()
  assert.deepEqual(await f.create(key), created(key))
  assert.equal(f.writes.length, 1)
})

test("a lost response locks the draft and retries verification without resubmitting", async () => {
  const f = fixture()
  const key = await ready(f)
  f.postError = new Error(secret)
  f.visible = false
  f.reads.length = 0
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.reads, ["bot-mascots", inspection, "bots", "navigation", "bots", "navigation"])
  f.reads.length = 0

  assert.deepEqual(await f.send("open"), unconfirmed)
  assert.deepEqual(await f.send("reload", key), unconfirmed)
  assert.deepEqual(await f.send("select", key, choice), unconfirmed)
  assert.deepEqual(await f.send("look", key, { part: "portrait", look }), unconfirmed)
  assert.deepEqual(await f.create(key, { name: "Other" }), unconfirmed)
  assert.deepEqual(f.reads, [])
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.deepEqual(f.targets, [])

  f.visible = true
  assert.deepEqual(await f.create(key), created(key))
  assert.deepEqual(f.reads, ["bots", "navigation", "bots", "navigation"])
  assert.equal(f.targets.length, 1)
  assert.equal(f.writes.length, 1)
})

test("a directory retry rejects a replacement for the verified session", async () => {
  const f = fixture()
  const key = await ready(f)
  f.directoryError = new Error(secret)
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.equal(f.targets.length, 1)

  delete f.directoryError
  f.navigation.sessions[0].createdAt = "replacement"
  assert.deepEqual(await f.create(key), unconfirmed)
  assert.equal(f.targets.length, 1)
  f.navigation.sessions[0].createdAt = "session-created"
  assert.deepEqual(await f.create(key), created(key))
  assert.equal(f.targets.length, 2)
  assert.equal(f.writes.length, 1)
})

test("overlapping create, cancel and open cannot replace a submission in flight", async () => {
  const f = fixture()
  const key = await ready(f)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  f.onPost = () => {
    delete f.onPost
    entered.resolve()
    return release.promise
  }
  const first = f.create(key)
  try {
    assert.equal(await Promise.race([entered.promise, first]), undefined)
    assert.equal(f.writes.length, 1)
    assert.deepEqual(await f.create(key), denied)
    assert.deepEqual(await f.send("close", key), denied)
    assert.deepEqual(await f.send("open"), denied)
    assert.deepEqual(f.targets, [])
  } finally {
    release.resolve()
  }
  assert.deepEqual(await first, created(key))
  assert.equal(f.writes.length, 1)
  assert.equal(f.targets.length, 1)
})

test("closing during discovery isolates the next editor from late replies and keys", async () => {
  const f = fixture()
  const old = Promise.withResolvers()
  f.discovery = old.promise
  const { key: stale } = await open(f)
  assert.deepEqual(await f.send("close", stale), success(stale))
  f.discovery = capabilities("small")
  const { key } = await open(f)
  assert.notEqual(key, stale)
  old.resolve(capabilities("large"))
  await setImmediate()
  assert.deepEqual(await f.send("poll", stale), denied)
  await select(f, key)
  f.reads.length = 0
  assert.deepEqual(await f.create(stale), denied)
  assert.deepEqual(await f.send("close", stale), denied)
  assert.deepEqual(await f.send("open", stale), denied)
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
  assert.deepEqual(await f.create(key), created(key))
  assert.equal(f.writes.length, 1)
})

test("canceling an unconfirmed creation retires its key without retrying it", async () => {
  const f = fixture()
  const stale = await ready(f)
  f.postError = new Error(secret)
  f.visible = false
  assert.deepEqual(await f.create(stale), unconfirmed)
  assert.deepEqual(await f.send("close", stale), success(stale))
  const key = await ready(f)
  assert.notEqual(key, stale)
  assert.deepEqual(await f.create(stale), denied)
  assert.deepEqual(await f.send("close", key), success(key))
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.targets, [])
})

test("malformed packets and private read errors stay opaque and discovery can reload", async () => {
  const f = fixture()
  for (const line of [null, "@other:" + secret, route + ":" + secret, route + ":null"]) {
    assert.deepEqual(await f.form(line), denied)
  }
  const oversized = route + ":" + JSON.stringify({ op: "open" }) + " ".repeat(65536)
  assert.deepEqual(await f.form(oversized), denied)
  assert.deepEqual(f.reads, [])
  f.mascots = new Error(secret)
  assert.deepEqual(await f.send("open"), denied)
  f.mascots = options()
  f.discovery = new Error(secret)
  const { key } = await open(f)
  await setImmediate()
  assert.deepEqual(await f.send("poll", key), denied)
  f.discovery = capabilities("small")
  assert.deepEqual(await f.send("reload", key), waiting(key))
  await select(f, key)
  assert.deepEqual(f.writes, [])
})

function success(key) {
  return { route, ok: true, key }
}

function waiting(key) {
  return { ...success(key), waiting: true }
}

function created(key) {
  return { ...success(key), selected_bot: key, bots: [{ id: key, name: "Fern" }] }
}

async function open(f) {
  const reply = await f.send("open")
  assert.equal(reply.route, route)
  assert.equal(reply.ok, true)
  assert.match(reply.key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  f.bot = receipt(reply.key)
  return reply
}

async function catalog(f, key, configured) {
  await setImmediate()
  const reply = await f.send("poll", key)
  assert.deepEqual(reply, {
    ...success(key),
    catalog: [
      {
        id: "studio",
        name: "Studio",
        configured,
        models: [
          { id: "small", name: "small" },
          { id: "large", name: "large" }
        ],
        efforts: [{ id: "high", name: "high" }],
        effort: "high"
      }
    ]
  })
}

async function select(f, key) {
  await catalog(f, key, "small")
  assert.deepEqual(await f.send("select", key, choice), waiting(key))
  await catalog(f, key, "large")
}

async function ready(f) {
  const { key } = await open(f)
  await select(f, key)
  return key
}

function fixture({ live = true } = {}) {
  const f = {
    info: { kind: "local", id: "server", machineId: "mac" },
    reads: [],
    writes: [],
    targets: [],
    mascots: options(),
    discovery: capabilities("small"),
    inspection: capabilities("large"),
    visible: true,
    navigation: home()
  }

  async function get(path) {
    f.reads.push(path)
    const result = await Promise.resolve(read(path))
    if (result instanceof Error) throw result
    return structuredClone(result)
  }

  function read(path) {
    if (path === "bot-mascots") return f.mascots
    if (path === discovery) return f.discovery
    if (path === inspection) return f.inspection
    const visible = f.visible && f.writes.length > 0
    if (path === "bots") return visible ? [f.bot] : []
    if (path === "navigation")
      return visible ? f.navigation : { projects: [], workspaces: [], sessions: [] }
    throw new Error("Unexpected read")
  }

  async function post(path, body) {
    f.writes.push({ path, body })
    await f.onPost?.()
    if (f.postError) throw f.postError
    return structuredClone(f.bot)
  }

  const directory = {
    async created(target) {
      f.targets.push(target)
      if (f.directoryError) throw f.directoryError
      return { ok: true, selected_bot: target.id, bots: [{ id: target.id, name: "Fern" }] }
    }
  }
  f.form = botSetup({ info: f.info, get, post: live ? post : undefined, directory })
  f.send = (op, key, fields) => f.form(route + ":" + JSON.stringify({ op, key, ...fields }))
  f.create = (key, changes) => f.send("create", key, { request: { ...request, ...changes } })
  return f
}

function options() {
  return {
    nextBotMascot: { color: "sunny" },
    colors: [{ id: "sunny" }],
    hats: [{ id: "none" }, { id: "beanie", hasAuto: true, swatches: [{ id: "red" }] }],
    eyewear: [{ id: "none" }, { id: "goggles", swatches: [{ id: "blue" }] }]
  }
}

function capabilities(model, account = "team") {
  const harness = {
    id: "studio",
    name: "Studio",
    auth: { activeAccountId: account },
    readiness: { state: "ready" }
  }
  const configOptions = [
    {
      id: "engine",
      category: "model",
      currentValue: model,
      options: [{ value: "small" }, { value: "large" }]
    },
    {
      id: "reasoning",
      category: "thought_level",
      currentValue: "high",
      options: [{ value: "high" }]
    }
  ]
  return { harnesses: [{ harness, configOptions }] }
}

function receipt(id) {
  return {
    id,
    serverId: "server",
    name: "Fern",
    symbolName: "sparkles",
    mascot,
    harnessId: "studio",
    configSelections,
    projectId: "project",
    workspaceId: "workspace",
    sessionId: "session",
    rootPath: "/bots/fern",
    projects: [],
    isArchived: false,
    createdAt: "bot-created"
  }
}

function home() {
  const owner = { serverId: "server", projectId: "project" }
  const workspace = {
    ...owner,
    id: "workspace",
    mainSessionId: "session",
    isArchived: false,
    createdAt: "workspace-created"
  }
  const session = {
    ...owner,
    id: "session",
    workspaceId: "workspace",
    harnessId: "studio",
    harnessAccountId: "team",
    configSelections,
    createdAt: "session-created"
  }
  return {
    projects: [{ id: "project", isBot: true, createdAt: "project-created" }],
    workspaces: [workspace],
    sessions: [session]
  }
}
