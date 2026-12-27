import assert from "node:assert/strict"
import test from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const action = "@server-preferences"
const timestamp = { wallMs: 1, counter: 2, deviceId: "fixture-id" }
const settings = {
  namespace: "settings",
  entries: [
    { key: "archivedChatRetention", value: "90-days", timestamp },
    { key: "shareCrashReports", value: false, timestamp },
    { key: "shareAnalytics", value: true, deleted: true, timestamp },
    { key: "extra", value: "internal", timestamp }
  ]
}

async function connect(t, fixture, options) {
  const client = await worktree(fixture.root, options)
  t.after(() => client.close())
  return client
}

test("Settings read the current server choices on demand and only return display fields", async (t) => {
  let calls = 0
  const fixture = await localServer(t, {
    routes: {
      "GET /v1/sync/settings": (body) => {
        assert.equal(body, undefined)
        ++calls
        return {
          status: 200,
          body: calls === 1 ? settings : { namespace: "settings", entries: [] }
        }
      }
    }
  })
  const client = await connect(t, fixture)
  assert.equal(calls, 0)
  assert.deepEqual(await client.open(action), {
    route: action,
    ok: true,
    server: { retention: "90-days", analytics: "unset", crash_reports: "off" }
  })
  assert.deepEqual(await client.open(action), {
    route: action,
    ok: true,
    server: { retention: "30-days", analytics: "unset", crash_reports: "unset" }
  })
  assert.equal(calls, 2)
  assert.deepEqual(fixture.prompts, [])
  assert.deepEqual(fixture.files, [])
})

test("profile settings and worktree frames never delegate to the server settings route", async (t) => {
  const fixture = await localServer(t)
  const client = await connect(t, fixture, { frame: { size: "1280x820", worktree: [true] } })
  await assert.rejects(client.open(action))
  await assert.rejects(client.open("@preferences:{}"))
})

test("server settings must still belong to the verified machine when the response arrives", async (t) => {
  const fixture = await localServer(t, {
    routes: {
      "GET /v1/sync/settings": (_, { info }) => {
        info.machineId = "replacement"
        return { status: 200, body: settings }
      }
    }
  })
  const client = await connect(t, fixture)
  await assert.rejects(client.open(action), /machine/i)
})

test("a failed or malformed settings read cannot synthesize choices", async (t) => {
  for (const response of [
    { status: 500, body: settings },
    { status: 200, body: { namespace: "settings" } },
    { status: 200, body: { ...settings, unexpected: "x".repeat(1024 * 1024) } }
  ]) {
    const fixture = await localServer(t, { routes: { "GET /v1/sync/settings": () => response } })
    const client = await connect(t, fixture)
    await assert.rejects(client.open(action), (error) => !error.message.includes("fixture-id"))
  }
})
