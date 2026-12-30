import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { createdAt, sessionId, setSession } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const accounts = "GET /v1/harnesses/codex/accounts"
const context = "GET /v1/sessions/" + sessionId + "/context"
const limits = "GET /v1/sessions/" + sessionId + "/usage-limits"
const stored = { used: 17954, size: 200000 }

function metricRequests(server) {
  return server.requests.filter((r) => [context, limits, accounts].includes(r))
}

async function fixture(t, mode = "interactive", unbound = false) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  const f = { ...server, navigation, routes }
  f.detail.usage = { ...stored }
  if (unbound) setSession(f, { harnessAccountId: undefined })
  f.active = {
    harnessId: "codex",
    id: "private-account",
    isActive: true,
    email: "sample@example.org"
  }
  f.context = {
    totalTokens: 21913,
    maxTokens: 200000,
    categories: [
      { name: "Input", tokens: 11630 },
      { name: "Cached input", tokens: 10283 },
      { name: "Free space", tokens: 178087 }
    ],
    mcpTools: [],
    detail: "do-not-show"
  }
  f.limits = {
    state: "available",
    harnessId: "codex",
    accountId: "private-account",
    accountEmail: "sample@example.org",
    fetchedAt: createdAt,
    plan: "plus",
    windows: [{ id: "primary", label: "5-hour limit", usedPercent: 17.5, durationMinutes: 300 }]
  }
  routes[accounts] = () => ({ status: 200, body: [f.active] })
  routes[context] = () => ({ status: 200, body: f.context })
  routes[limits] = () => ({ status: 200, body: f.limits })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  f.open = await pipe(t, client.open)
  f.chat = await f.open(sessionId)
  f.key = f.chat.usage_key
  t.after(() => assert.deepEqual(mutations(f), []))
  return f
}

function route(f, key = f.key, serial = 1) {
  return "@usage:" + sessionId + ":" + key + ":" + serial
}

async function settle(f, id) {
  const signal = AbortSignal.timeout(10000)
  let result = await f.open(id)
  assert.equal(result.route, id)
  while (result.waiting) {
    assert.deepEqual(result, { route: id, ok: true, waiting: true })
    await setImmediate(undefined, { signal })
    result = await f.open(id)
  }
  return result
}

test(
  "inspector usage shows stored counts on chat open without probing a provider",
  local,
  async (t) => {
    const f = await fixture(t)
    assert.deepEqual(f.chat.token_usage, { total: 17954, limit: 200000, categories: [], tools: [] })
    assert.ok(f.key)
    assert.deepEqual(metricRequests(f), [])
    assert.equal((await f.open(sessionId)).usage_key, f.key)
    const id = route(f)
    assert.ok(openRoute(id))
    const page = await settle(f, id)
    assert.equal(page.ok, true)
    assert.equal(page.metrics.context.total, 21913)
    assert.equal(page.metrics.context.categories[2].name, "Free space")
    assert.deepEqual(page.metrics.limits, {
      plan: "plus",
      windows: [{ name: "5-hour limit", percent: 17.5, minutes: 300, reset: 0 }],
      credits: ""
    })
    assert.doesNotMatch(
      JSON.stringify(page),
      /private-account|sample@|do-not-show|harnessId|agentSessionId/
    )
    assert.deepEqual(metricRequests(f).toSorted(), [context, limits].toSorted())
  }
)

test(
  "read-only inspector never requests account status, context or usage, even for a direct reader request",
  local,
  async (t) => {
    const f = await fixture(t, "read-only")
    assert.equal(f.chat.token_usage.total, 17954)
    assert.equal(f.key, undefined)
    const id = route(f, randomUUID())
    assert.deepEqual(await settle(f, id), { route: id, ok: false })
    assert.deepEqual(metricRequests(f), [])
  }
)

test("usage reports retain whichever individual section is available", local, async (t) => {
  const f = await fixture(t)
  f.context = null
  const first = await settle(f, route(f))
  assert.equal(first.metrics.limits.plan, "plus")
  assert.equal(first.metrics.context, undefined)
  f.routes[context] = () => ({
    status: 200,
    body: { totalTokens: 4, maxTokens: 19, categories: [], mcpTools: [] }
  })
  f.routes[limits] = () => ({ status: 503, body: { message: "private" } })
  const next = await settle(f, route(f, f.key, 2))
  assert.equal(next.metrics.context.total, 4)
  assert.equal(next.metrics.limits, undefined)
  f.routes[context] = () => ({ status: 403, body: {} })
  const failed = route(f, f.key, 3)
  assert.deepEqual(await settle(f, failed), { route: failed, ok: false })
})

test(
  "context permits provider-specific categories and omits unknown tools without losing the totals",
  local,
  async (t) => {
    const f = await fixture(t)
    const other = { name: "System tools (deferred)", tokens: 302, isDeferred: true }
    const custom = { name: "mcp__notes__find_pages", serverName: "notes", tokens: 306 }
    f.context.categories.push(
      other,
      { name: "Compact buffer", tokens: 3500 },
      { name: "not public", tokens: 254 }
    )
    f.context.mcpTools.push(custom, { name: "internal /tmp", serverName: "custom", tokens: 1 })
    const page = await settle(f, route(f))
    const model = page.metrics.context
    assert.equal(model.total, 21913)
    assert.deepEqual(
      model.categories.map((row) => row.name),
      ["Input", "Cached input", "Compact buffer", "Free space", other.name]
    )
    assert.deepEqual(model.tools, [
      { name: custom.name, server: "notes", tokens: 306, loaded: false }
    ])
    assert.doesNotMatch(JSON.stringify(page), /not public|internal|tmp/)
  }
)

test(
  "active account fallback rechecks identity before publishing percentages",
  local,
  async (t) => {
    const f = await fixture(t, "interactive", true)
    const page = await settle(f, route(f))
    assert.equal(page.metrics.limits.plan, "plus")
    assert.equal(metricRequests(f).filter((r) => r === accounts).length, 2)
    f.routes[limits] = () => {
      f.active.id = "replaced"
      return { status: 200, body: f.limits }
    }
    const next = await settle(f, route(f, f.key, 2))
    assert.equal(next.metrics.limits, undefined)
    assert.ok(next.metrics.context)
  }
)

test(
  "inspector binds both explicit provider and account and never substitutes the active account",
  local,
  async (t) => {
    const f = await fixture(t)
    f.limits.accountId = "other-account"
    assert.equal((await settle(f, route(f))).metrics.limits, undefined)
    f.limits.accountId = "private-account"
    f.limits.harnessId = "claude-code"
    assert.equal((await settle(f, route(f, f.key, 2))).metrics.limits, undefined)
    assert.ok(!metricRequests(f).includes(accounts))
  }
)

test("refuse usage queries across a changed model, agent or checkout", local, async (t) => {
  const f = await fixture(t)
  const old = f.key
  const changes = [
    { configSelections: { model: "other" } },
    { agentSessionId: "other-native-thread" },
    { harnessAccountId: "other" },
    { harnessId: "opencode" }
  ]
  for (const change of changes) {
    setSession(f, change)
    const id = route(f)
    assert.deepEqual(await settle(f, id), { route: id, ok: false })
    const chat = await f.open(sessionId)
    assert.ok(chat.usage_key && chat.usage_key !== f.key)
    f.key = chat.usage_key
  }
  assert.equal((await settle(f, route(f, old))).ok, false)
  f.navigation.checkouts[0].path += "/other"
  assert.equal((await settle(f, route(f))).ok, false)
  assert.deepEqual(metricRequests(f), [])
})

test(
  "inspector discards late usage responses when snapshots regress or change",
  local,
  async (t) => {
    const f = await fixture(t)
    for (const mutate of [
      () => {
        f.navigation.eventCursor--
      },
      () => {
        f.detail.eventCursor--
      },
      () => setSession(f, { harnessAccountId: "other" }),
      () => setSession(f, { metadata: { private: true } })
    ]) {
      const backup = structuredClone({ navigation: f.navigation, detail: f.detail })
      f.routes[limits] = () => {
        mutate()
        return { status: 200, body: f.limits }
      }
      const id = route(f)
      assert.deepEqual(await settle(f, id), { route: id, ok: false })
      Object.assign(f.detail, backup.detail)
      Object.assign(f.navigation, backup.navigation)
    }
  }
)

test(
  "inspector rejects private summaries and hidden context or usage objects",
  local,
  async (t) => {
    const f = await fixture(t)
    f.detail.usage.metadata = { private: true }
    assert.equal((await f.open(sessionId)).token_usage, undefined)
    f.context.categories[1].hidden = true
    f.limits.metadata = { private: true }
    const id = route(f)
    assert.deepEqual(await settle(f, id), { route: id, ok: false })
    setSession(f, { metadata: { sensitive: true } })
    const pending = await f.open(sessionId)
    assert.equal(pending.usage_key, undefined)
    assert.equal(pending.token_usage, undefined)
  }
)

test("the usage reader accepts only exact session, offer and positive request numbers", () => {
  const key = randomUUID()
  for (const bad of ["", "0", "1\n", "2:plan", "1/2", "a", "2".repeat(21)])
    assert.equal(openRoute(route({}, key, bad)), false)
  assert.equal(openRoute(route({}, "x")), false)
  assert.equal(openRoute("@usage:../../files:" + key + ":1"), false)
})
