import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { fake, installed } from "./settings-plugins-fixture.mjs"
import { pluginsPanel } from "./settings-plugins.mjs"
import { rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import {
  action,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const authority = "https://accounts.example.invalid/sign-in?private=never-return"
const target = () =>
  installed({
    url: "https://notebooks.invalid/api/tenant",
    name: "Notebooks",
    connectionState: "needsAuthorization"
  })
const ticket = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

function fixture() {
  const server = target()
  const state = fake(server)
  state.secureFields = true
  state.signInPort = 8080
  state.blocked = []
  state.blockedPublishers = () => state.blocked
  state.reply = () => ({ authorizationUrl: authority })
  const open = settingsService({ plugins: pluginsPanel }, state)
  const details = async () => {
    const list = await page(open, start("plugins"))
    return page(open, action(list, "Details"))
  }
  const signIn = async () => finish(open, action(await details(), "Sign In…"))
  return { state, open, server, details, signIn }
}

function checkHandoff(result, port, route) {
  assert.ok(result.ok)
  assert.equal(result.plugin_port, port)
  assert.match(result.plugin_ticket, ticket)
  assert.equal(route.split("?ticket=")[1], result.plugin_ticket)
  assert.ok(result.panel.back)
  assert.equal(result.panel.watch_ms, 2000)
  assert.doesNotMatch(JSON.stringify(result), /never-return|accounts.example.invalid|api\/tenant/)
  assert.ok(!JSON.stringify(result.panel).includes(result.plugin_ticket))
}

test("one confirmed sign-in starts one browser handoff, then reads status until connected", async () => {
  const { state, open, server, details } = fixture()
  const first = await details()
  const startLink = first.actions.find((item) => item.plugin_login)
  assert.match(startLink.confirm, /https:\/\/notebooks.invalid/)
  assert.ok(!startLink.confirm.includes("tenant"))
  const request = action(first, "Sign In…")
  assert.deepEqual(open(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(state.writes, [])
  const result = await finish(open, request)
  assert.equal(state.writes.length, 1)
  const [write] = state.writes
  checkHandoff(result, state.signInPort, write.path)
  assert.deepEqual(write, {
    method: "POST",
    path: "mcps/" + encodeURIComponent(server.id) + "/oauth-start?ticket=" + result.plugin_ticket,
    body: undefined,
    status: 201
  })
  assert.deepEqual(open(line(request)), rejected)
  const watch = { watch: result.panel.token }
  const same = await finish(open, watch)
  assert.ok(same.unchanged)
  assert.equal(same.plugin_ticket, undefined)
  server.connectionState = "connected"
  server.updatedAt = "2026-01-02T04:04:05.000Z"
  const done = await finish(open, watch)
  assert.equal(done.panel.title, "Notebooks")
  assert.equal(done.plugin_ticket, undefined)
  assert.equal(done.panel.watch_ms, undefined)
  assert.match(JSON.stringify(done), /Sign Out/)
  assert.deepEqual(open(line(watch)), rejected)
  assert.equal(state.writes.length, 1)
})

test("the sign-in action stays hidden when the server or mode cannot support it", async () => {
  for (const change of [
    (state, server) => {
      server.authType = "bearer"
    },
    (state, server) => {
      server.url = "http://external.invalid"
    },
    (state, server) => {
      server.url = "https://account:password@example.invalid"
    },
    (state, server) => {
      server.enabled = false
    },
    (state, server) => {
      server.connectionState = "connected"
    },
    (state) => {
      state.write = undefined
    },
    (state) => {
      state.signInPort = 0
    },
    (state) => {
      state.signInPort = 65536
    },
    (state) => {
      state.blocked = ["Notebooks.Invalid"]
    }
  ]) {
    const { server, state, details } = fixture()
    change(state, server)
    const plugin = await details()
    assert.ok(!plugin.actions.some((item) => item.plugin_login))
    assert.deepEqual(state.writes, [])
  }
})

test("replaced installation, identity, URL and blocked publishers cancel before starting sign-in", async () => {
  for (const change of [
    (state, server) => {
      server.createdAt = "2026-01-02T05:04:05.000Z"
    },
    (state, server) => {
      server.url += "/other"
    },
    (state, server) => {
      server.id = "another"
    },
    (state) => {
      state.blocked = ["notebooks.invalid"]
    },
    (state) => {
      state.info.id = "other"
    }
  ]) {
    const { server, state, details, open } = fixture()
    const request = action(await details(), "Sign In…")
    change(state, server)
    const result = await finish(open, request)
    assert.equal(result.plugin_ticket, undefined)
    assert.equal(result.panel.watch_ms, undefined)
    assert.ok(result.panel.note)
    assert.deepEqual(state.writes, [])
  }
})

test("handoff only for a safe destination on the same revalidated plugin", async () => {
  for (const change of [
    () => ({ authorizationUrl: "file:///tmp/file" }),
    () => ({ authorizationUrl: "http://accounts.invalid/" }),
    () => ({ authorizationUrl: "http://127.0.0.1:9999/v1/mcps/oauth/complete" }),
    () => ({ authorizationUrl: "https://user:password@accounts.invalid" }),
    () => ({ authorizationUrl: null }),
    (server) => {
      server.url += "/new"
      return { authorizationUrl: authority }
    }
  ]) {
    const { server, state, signIn } = fixture()
    state.reply = () => change(server)
    const response = await signIn()
    assert.equal(response.plugin_ticket, undefined)
    assert.equal(response.panel.watch_ms, undefined)
    assert.ok(response.panel.note)
    assert.equal(state.writes.length, 1)
    assert.doesNotMatch(JSON.stringify(response), /never-return|password|accounts.invalid/)
  }
})

test("already signed in uses the exact completion path and can settle before browser launch", async () => {
  const { server, state, signIn } = fixture()
  state.reply = () => {
    server.connectionState = "connected"
    return { authorizationUrl: "http://127.0.0.1:8080/v1/mcps/oauth/complete" }
  }
  const response = await signIn()
  assert.equal(response.plugin_ticket, undefined)
  assert.match(JSON.stringify(response.panel), /Sign Out/)
})

test("changing plugin owners while waiting does not report a successful connection", async () => {
  const { open, server, state, signIn } = fixture()
  const result = await signIn()
  const watch = { watch: result.panel.token }
  server.createdAt = "2026-02-01T00:00:00.000Z"
  server.connectionState = "connected"
  const response = await finish(open, watch)
  assert.ok(response.panel.note)
  assert.doesNotMatch(JSON.stringify(response.panel), /Sign Out/)
  assert.equal(response.plugin_ticket, undefined)
  assert.deepEqual(open(line(watch)), rejected)
  assert.equal(state.writes.length, 1)
})

test("leaving an active sign-in invalidates its timer without revoking the account", async () => {
  const { open, state, signIn } = fixture()
  const result = await signIn()
  await page(open, start("plugins"))
  assert.deepEqual(open(line({ watch: result.panel.token })), rejected)
  assert.equal(state.writes.length, 1)
})

test(
  "the managed transport sends a bodyless OAuth start for the selected server only",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const plugin = target()
    const prefix = "POST /v1/mcps/" + encodeURIComponent(plugin.id) + "/oauth-start?ticket="
    const routes = new Proxy(
      {},
      {
        get(_, key) {
          if (typeof key !== "string" || !key.startsWith(prefix)) return undefined
          return (body) => {
            assert.equal(body, undefined)
            assert.match(key.slice(prefix.length), ticket)
            return { status: 201, body: { authorizationUrl: authority } }
          }
        }
      }
    )
    const server = await managedServer(t, { routes })
    server.pages.set("/v1/mcps", [plugin])
    server.pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
    for (const mode of ["read-only", "interactive"]) {
      const client = await managedClient(server.home, mode)
      t.after(() => client.close())
      const open = await pipe(t, client.open)
      const home = await page(open, start("plugins"))
      const details = await page(open, action(home, "Details"))
      if (mode === "read-only") {
        assert.ok(!details.actions.some((item) => item.plugin_login))
        continue
      }
      const request = action(details, "Sign In…")
      assert.deepEqual(await open(line({ ...request, confirmed: false })), rejected)
      assert.deepEqual(mutations(server), [])
      const result = await finish(open, request)
      const writes = mutations(server)
      assert.equal(writes.length, 1)
      checkHandoff(result, server.record.port, writes[0])
      plugin.connectionState = "connected"
      const done = await finish(open, { watch: result.panel.token })
      assert.match(JSON.stringify(done), /Sign Out/)
      assert.deepEqual(mutations(server), writes)
    }
  }
)
