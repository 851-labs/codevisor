import assert from "node:assert/strict"
import { createInterface } from "node:readline"
import { PassThrough } from "node:stream"
import { setImmediate } from "node:timers/promises"

import { managedServer } from "./mac/managed-fixture.mjs"
import { serveReader } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

export const route = "@settings-panel"
export const failure = { route, ok: false }
export const date = "2026-01-02T03:04:05.000Z"
export const timestamp = { wallMs: 1, counter: 0, deviceId: "test" }

export function line(input) {
  return route + ":" + JSON.stringify(input)
}

export function start(tab) {
  return { tab, token: "", action: 0, confirmed: false, fields: [] }
}

export function action(panel, title) {
  const rows = panel.groups.flatMap((group) => group.rows)
  const actions = [...panel.actions, ...rows.flatMap((row) => row.actions)]
  const button = actions.find((entry) => entry.title === title)
  assert.ok(button && !button.disabled, title)
  return {
    tab: panel.tab,
    token: panel.token,
    action: button.id,
    confirmed: Boolean(button.confirm),
    fields: panel.fields.map(({ key, value }) => ({ key, value }))
  }
}

export async function finish(open, input) {
  return poll(open, await open(line(input)))
}

async function poll(open, pending) {
  assert.equal(pending.route, route)
  assert.equal(pending.waiting, true)
  assert.ok(pending.key)
  const request = line({ task: pending.key })
  const deadline = AbortSignal.timeout(10000)
  while (true) {
    await setImmediate(undefined, { signal: deadline })
    const reply = await open(request)
    assert.equal(reply.route, route)
    assert.equal(reply.key, pending.key)
    if (!reply.waiting) return reply
  }
}

export async function page(open, input) {
  const reply = await finish(open, input)
  assert.equal(reply.ok, true, reply.reason)
  assert.equal(reply.panel.tab, input.tab)
  return reply.panel
}

export async function pipe(t, open, callbacks = {}) {
  const incoming = new PassThrough()
  const outgoing = new PassThrough()
  const reader = createInterface({ input: outgoing })
  const lines = reader[Symbol.asyncIterator]()
  const done = serveReader("{}", open, callbacks, incoming, outgoing)
  t.after(async () => {
    incoming.end()
    await done
    reader.close()
    outgoing.destroy()
  })
  assert.equal((await lines.next()).value, "{}")
  return async (request) => {
    incoming.write(request + "\n")
    const result = await lines.next()
    if (!result.done) return JSON.parse(result.value)
    return undefined
  }
}

export function reports(pages) {
  const ready = { id: "pi", name: "Pi", state: "ready", installed: true, version: "1.0" }
  pages.get("/v1/info").platform = "darwin"
  pages.set("/v1/updates/run", { state: "idle", harnessIds: [], pausing: 0, startedAt: date })
  pages.set("/v1/sync/harnesses", {
    namespace: "harnesses",
    entries: [{ key: "pi", value: { installed: true, enabled: true }, timestamp }]
  })
  pages.set("/v1/sync/harness-readiness", {
    namespace: "harness-readiness",
    entries: [{ key: "local", value: { harnesses: [ready] }, timestamp }]
  })
}

export function mutations(server) {
  return server.requests.filter((request) => !request.startsWith("GET "))
}

export async function interactiveHarness(t) {
  const harness = {
    id: "pi",
    name: "Pi",
    source: "registry",
    enabled: true,
    settings: { global: { installed: true, enabled: true } },
    readiness: { state: "ready", version: "1.0", path: "/fixture/bin/pi" },
    updateInfo: {
      installedVersion: "1.0",
      latestVersion: "1.1",
      updateAvailable: true,
      installOrigin: "npm",
      source: "npm",
      checkedAt: date
    }
  }
  const catalog = { status: 200, body: [harness] }
  const server = await managedServer(t, {
    routes: {
      "GET /v1/harnesses?include=lifecycle": () => catalog,
      "POST /v1/harnesses/rescan": (body) => {
        assert.deepEqual(body, {})
        return catalog
      },
      "POST /v1/harnesses/check-updates": (body) => {
        assert.deepEqual(body, { harnessIds: ["pi"] })
        return catalog
      },
      "POST /v1/harnesses/pi/update": (body) => {
        assert.deepEqual(body, {})
        return { status: 202, body: { accepted: true } }
      }
    }
  })
  reports(server.pages)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { client, server }
}
