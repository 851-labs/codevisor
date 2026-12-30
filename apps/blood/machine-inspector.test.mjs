import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { inspectorActivity } from "./inspector-activity.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const route = "@machine-stats:1"
const endpoint = "GET /v1/machine/stats"
const raw = {
  sampledAt: "2026-10-01T12:00:00.001Z",
  uptimeSeconds: 126,
  cpu: { model: "Apple M4 Max", cores: 14, usedPercent: 31.25, history: [] },
  memory: { usedBytes: 4294967296, totalBytes: 17179869184 },
  hostname: "undisclosed",
  latency: 2147483647
}

async function fixture(t, mode, handle) {
  const routes = { [endpoint]: handle }
  const server = await managedServer(t, { routes })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  t.after(() => assert.deepEqual(mutations(server), []))
  return { open, server }
}

async function settle(open, request = route) {
  const signal = AbortSignal.timeout(5000)
  let reply = await open(request)
  assert.deepEqual(reply, { route: request, ok: true, waiting: true })
  while (reply.waiting) {
    await setImmediate(undefined, { signal })
    reply = await open(request)
  }
  assert.equal(reply.route, request)
  return reply
}

for (const mode of ["interactive", "read-only"]) {
  test(
    "Machine reads only live stats for the verified " + mode + " connection",
    local,
    async (t) => {
      const { server, open } = await fixture(t, mode, () => ({ status: 200, body: raw }))
      assert.equal(server.requests.includes(endpoint), false)
      const start = server.requests.length
      const reply = await settle(open)
      assert.equal(reply.ok, true)
      const { machine_stats: sample } = reply
      assert.deepEqual(sample.memory, { used: 4294967296, total: 17179869184 })
      assert.equal(sample.cpu.percent, 31.25)
      assert.ok(sample.latency >= 0 && sample.latency < 5000)
      assert.equal(JSON.stringify(reply).includes("undisclosed"), false)
      assert.deepEqual(server.requests.slice(start), [
        "GET /v1/health",
        "GET /v1/info",
        endpoint,
        "GET /v1/health",
        "GET /v1/info"
      ])
    }
  )
}

test("A changed machine after the read gets no sample", local, async (t) => {
  const { open } = await fixture(t, "interactive", (_, { info }) => {
    info.machineId = "different"
    return { status: 200, body: raw }
  })
  assert.deepEqual(await settle(open), { route, ok: false })
})

test(
  "Stats reject incomplete, oversized and private readings before recovering",
  local,
  async (t) => {
    const fixtures = [
      { status: 204, body: {} },
      { status: 200, body: { ...raw, storage: "a".repeat(65536) } },
      { status: 200, body: { ...raw, metadata: { hidden: true } } },
      { status: 200, body: { ...raw, cpu: { ...raw.cpu, private: true } } },
      { status: 200, body: { ...raw, memory: { ...raw.memory, visible: false } } },
      { status: 200, body: raw }
    ]
    const { open } = await fixture(t, "read-only", () => fixtures.shift())
    for (let i = 1; i <= 5; i++) {
      const request = "@machine-stats:" + i
      assert.deepEqual(await settle(open, request), { route: request, ok: false })
    }
    assert.equal((await settle(open, "@machine-stats:6")).machine_stats.uptime, 126)
  }
)

test("A new Machine visit cannot inherit the first visit's pending sample", async () => {
  const { resolve, promise } = Promise.withResolvers()
  let calls = 0
  const get = async () => (++calls === 1 ? promise : { ...raw, uptimeSeconds: 222 })
  const client = inspectorActivity({ routes: new Map(), info: { id: "local" } }, get)
  const next = "@machine-stats:2"
  assert.equal(client.poll(route).waiting, true)
  assert.equal(client.poll(next).waiting, true)
  assert.equal(calls, 1)
  resolve(raw)
  await setImmediate()
  assert.equal(client.poll(next).waiting, true)
  await setImmediate()
  assert.equal(client.poll(next).machine_stats.uptime, 222)
  assert.equal(calls, 2)
})

test("Machine accepts only a positive, bounded serial", () => {
  assert.ok(openRoute(route))
  for (const serial of ["", "0", "-1", "01", "a", "1:2", "?", "1/2", "9".repeat(21)]) {
    assert.equal(openRoute("@machine-stats:" + serial), false)
  }
})
