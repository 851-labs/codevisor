import assert from "node:assert/strict"
import { test } from "node:test"

import { localServer } from "./local-server-fixture.mjs"
import { fetch as loopback } from "./mac/loopback.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import {
  action,
  date,
  failure,
  finish,
  interactiveHarness,
  line,
  mutations,
  page,
  pipe,
  reports,
  route,
  start,
  timestamp
} from "./settings-transport-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const managed = { skip: process.platform === "win32" }

test(
  "the installed reader polls all panels without writes or provider discovery in read-only mode",
  managed,
  async (t) => {
    const server = await managedServer(t)
    const { pages, requests } = server
    reports(pages)
    pages.set("/v1/skills", { dir: "/skills", skills: [] })
    pages.set("/v1/mcps", [])
    pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
    pages.set("/v1/sandbox-accounts", { accounts: [] })
    pages.set("/v1/sandbox-profiles", { profiles: [] })
    pages.set("/v1/sandboxes", [])
    pages.set("/v1/cloud", { connected: false })
    pages.set("/v1/sync/settings", { namespace: "settings", entries: [] })
    const client = await managedClient(server.home, "read-only")
    t.after(() => client.close())
    const open = await pipe(t, client.open)

    assert.deepEqual(await open(route + ":{private"), failure)
    assert.deepEqual(await open(line(start("Skills"))), failure)
    assert.deepEqual(await open(line(start("constructor"))), failure)
    assert.deepEqual(await open(line({ private: "x".repeat(901 * 1024) })), failure)

    const skills = await page(open, start("skills"))
    assert.equal(skills.groups[0].note, "No skills yet.")
    assert.deepEqual(skills.actions, [])
    const plugins = await page(open, start("plugins"))
    assert.equal(plugins.groups[1].rows[0].title, "No plugins added yet.")
    const sandboxes = await page(open, start("sandboxes"))
    assert.equal(
      sandboxes.groups.find((g) => g.title === "Profiles").rows[0].title,
      "No profiles yet"
    )
    const machines = await page(open, start("machines"))
    assert.deepEqual(machines.groups.at(-1).rows[0].actions, [])
    const harnesses = await page(open, start("harnesses"))
    assert.equal(harnesses.groups[0].rows[0].title, "Pi")
    const refreshed = await page(open, action(harnesses, "Refresh"))
    assert.deepEqual(
      refreshed.actions.map((item) => item.title),
      ["Refresh"]
    )
    const updates = await page(open, start("updates"))
    assert.deepEqual(
      updates.actions.map((item) => item.title),
      ["Refresh Status"]
    )
    const account = await page(open, start("account"))
    assert.equal(account.groups[0].rows[0].value, "Not linked")
    const privacy = await page(open, start("privacy"))
    assert.equal(privacy.groups[0].rows[0].value, "After 30 days")
    assert.deepEqual(privacy.groups[1].rows[0].actions, [])
    assert.deepEqual(
      await open(line({ ...start("privacy"), token: privacy.token, action: 2 })),
      failure
    )
    assert.deepEqual(mutations(server), [])
    assert.deepEqual(
      requests.filter((request) =>
        /capabilities|\/v1\/harnesses|maximums|availability|sandbox-providers/.test(request)
      ),
      []
    )
  }
)

test("offline pipes never dispatch panels and frame refusals do not echo the request", async (t) => {
  const offline = await pipe(t, assert.fail, { offline: true })
  assert.equal(await offline(line(start("skills"))), undefined)

  const server = await localServer(t)
  const client = await worktree(server.root, { frame: { size: "1280x820", worktree: [true] } })
  t.after(() => client.close())
  const request = line({ ...start("skills"), private: "confidential" })
  await assert.rejects(client.open(request))
  const open = await pipe(t, client.open)
  assert.deepEqual(await open(request), failure)
  assert.equal(server.requests.includes("GET /v1/skills"), false)
})

test(
  "the installed reader saves a confirmed privacy preference, reloads it and rejects replay",
  managed,
  async (t) => {
    t.mock.method(globalThis, "fetch", loopback)
    const path = "/v1/sync/settings"
    const server = await managedServer(t, {
      routes: {
        ["PUT " + path]: (body) => {
          const [entry] = body.entries
          assert.equal(entry.key, "shareAnalytics")
          assert.equal(entry.value, true)
          server.pages.set(path, { namespace: "settings", entries: [entry] })
          return { status: 200, body: server.pages.get(path) }
        }
      }
    })
    server.pages.set(path, {
      namespace: "settings",
      entries: [{ key: "shareAnalytics", value: false, timestamp }]
    })
    server.pages.set("/v1/feature-flags", {
      flags: [{ id: "voice", title: "Voice", description: "Use voice", enabled: true }]
    })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const open = await pipe(t, client.open)
    const panel = await page(open, start("privacy"))
    assert.equal(panel.voice_enabled, true)
    const change = action(panel, "Turn On")
    assert.equal(change.confirmed, true)
    assert.deepEqual(await open(line({ ...change, confirmed: false })), failure)
    assert.deepEqual(mutations(server), [])
    const saved = await page(open, change)
    assert.equal(saved.groups[1].rows[0].checked, true)
    assert.equal(saved.voice_enabled, true)
    assert.deepEqual(await open(line(change)), failure)
    assert.deepEqual(mutations(server), ["PUT " + path])
    assert.equal(server.requests.filter((request) => request === "GET " + path).length, 3)
    assert.equal((await open("@server-preferences")).server.analytics, "on")
  }
)

test("worktree settings need live access and management additionally needs the harness flag", async (t) => {
  const harness = {
    id: "pi",
    name: "Pi",
    source: "registry",
    enabled: true,
    settings: { global: { installed: true, enabled: true } },
    readiness: { state: "ready" }
  }
  const server = await localServer(t, {
    routes: {
      "GET /v1/harnesses?include=lifecycle": () => ({ status: 200, body: [harness] }),
      "PATCH /v1/harnesses/pi": (body) => {
        assert.deepEqual(body, { enabled: false })
        harness.enabled = false
        harness.settings.global.enabled = false
        return { status: 200, body: harness }
      },
      "PUT /v1/cloud/direct-paths": (body) => {
        assert.deepEqual(body, { allowed: false })
        return { status: 200, body: { pathPolicy: "relay-only" } }
      }
    }
  })
  reports(server.pages)
  for (const options of [{}, { manageHarnesses: true }, { live: true }]) {
    const client = await worktree(server.root, options)
    t.after(() => client.close())
    const harnesses = await page(client.open, start("harnesses"))
    assert.match(harnesses.note, /read-only/i)
    const updates = await page(client.open, start("updates"))
    assert.deepEqual(
      updates.actions.map((button) => button.title),
      ["Refresh Status"]
    )
    const machines = await page(client.open, start("machines"))
    if (options.live) {
      const changed = await page(client.open, action(machines, "Turn Off"))
      assert.match(changed.groups.at(-1).note, /relay/)
    } else assert.deepEqual(machines.groups.at(-1).rows[0].actions, [])
  }
  assert.equal(server.requests.includes("GET /v1/harnesses?include=lifecycle"), false)
  assert.deepEqual(mutations(server), ["PUT /v1/cloud/direct-paths"])
  const client = await worktree(server.root, { live: true, manageHarnesses: true })
  t.after(() => client.close())
  const updates = await page(client.open, start("updates"))
  assert.ok(updates.actions.some((button) => button.title === "Check for Updates"))
  const panel = await page(client.open, start("harnesses"))
  const details = await page(client.open, action(panel, "Details"))
  const changed = await page(client.open, action(details, "Disable"))
  assert.equal(changed.note, "Preference saved.")
  assert.deepEqual(mutations(server), ["PUT /v1/cloud/direct-paths", "PATCH /v1/harnesses/pi"])
})

test(
  "Mac PUT admits only exact settings targets and preserves one canonical encoding",
  managed,
  async (t) => {
    const paths = [
      "skills/Review%20%23%3F%25",
      "mcps/service%2Fa%20%3F%23%25/machine-state",
      "sandbox-profiles/profile%2F1%3F%23",
      "sync/settings",
      "cloud/direct-paths"
    ]
    const accepted = paths.map((path) => "PUT /v1/" + path)
    const routes = Object.fromEntries(
      accepted.map((request) => [request, (body) => ({ status: 200, body })])
    )
    const server = await managedServer(t, { routes })
    const base = "http://127.0.0.1:" + server.record.port + "/v1/"
    const options = {
      method: "PUT",
      redirect: "error",
      signal: t.signal,
      headers: { "Content-Type": "application/json" },
      body: '{"value":"é"}'
    }
    for (const path of paths) {
      const response = await loopback(base + path, options)
      assert.deepEqual(await response.json(), { value: "é" })
    }
    const denied = [
      "sync/harnesses",
      "sync/settings/",
      "sync/settings?",
      "sync/settings#",
      "sync/%73ettings",
      "other/../sync/settings",
      "cloud/direct-paths?test=1",
      "sandbox-profiles/a/b",
      "sandbox-profiles/a%2fb",
      "sandbox-profiles/a%2F..",
      "mcps/id/machine-state/other",
      "mcps/%00/machine-state",
      "mcps/id/other",
      "skills/a%2Fb",
      "skills/a%5Cb",
      "skills/..",
      "skills/%FF",
      "skills/%41",
      "skills/ab\n"
    ].map((path) => base + path)
    denied.push(
      new URL(base + "sync/settings"),
      base.replace("127.0.0.1", "127.1") + "sync/settings"
    )
    for (const input of denied)
      await assert.rejects(loopback(input, options), /Unsupported local request/)
    assert.deepEqual(server.requests, accepted)
  }
)

test(
  "deleting an encoded plugin ID requires an empty 204 and reloads the inventory",
  managed,
  async (t) => {
    t.mock.method(globalThis, "fetch", loopback)
    const path = "DELETE /v1/mcps/service%2Fa%20%3F%23%25"
    const plugin = {
      id: "service/a ?#%",
      name: "Issues",
      kind: "managed",
      transport: "http",
      authType: "none",
      connectionState: "connected",
      enabled: true,
      canRemove: true,
      createdAt: date,
      updatedAt: date
    }
    let status = 200
    const server = await managedServer(t, {
      routes: {
        [path]: (body) => {
          assert.equal(body, undefined)
          if (status === 204) server.pages.set("/v1/mcps", [])
          return { status, body: status === 200 ? {} : undefined }
        }
      }
    })
    server.pages.set("/v1/mcps", [plugin])
    server.pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    async function remove() {
      const plugins = await page(client.open, start("plugins"))
      const details = await page(client.open, action(plugins, "Details"))
      return finish(client.open, action(details, "Remove Plugin"))
    }
    assert.equal((await remove()).reason, "unconfirmed")
    status = 204
    const result = await remove()
    assert.equal(result.panel.groups[1].rows[0].title, "No plugins added yet.")
    assert.deepEqual(mutations(server), [path, path])
  }
)

test(
  "a settings change requires exact status, bounded UTF-8 JSON and the original machine",
  managed,
  async (t) => {
    const path = "PUT /v1/cloud/direct-paths"
    const state = { pathPolicy: "relay-only" }
    const headers = { "Content-Type": "application/json" }
    const malformed = Buffer.concat([
      Buffer.from('{"other":"'),
      Buffer.from([255]),
      Buffer.from('"}')
    ])
    let respond
    const server = await managedServer(t, { routes: { [path]: (_, { info }) => respond(info) } })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const cases = [
      () => ({ status: 201, body: state }),
      () => ({ status: 200, headers, bytes: malformed }),
      () => ({ status: 200, headers, bytes: Buffer.from("{}{}") }),
      () => ({ status: 200, body: { ...state, extra: "x".repeat(2 * 1024 * 1024) } }),
      (info) => {
        info.machineId = "replacement"
        return { status: 200, body: state }
      }
    ]
    for (respond of cases) {
      const panel = await page(client.open, start("machines"))
      const result = await finish(client.open, action(panel, "Turn Off"))
      assert.deepEqual(result, { ...failure, key: result.key, reason: "unconfirmed" })
    }
    assert.deepEqual(
      mutations(server),
      cases.map(() => path)
    )
    assert.equal(server.requests.includes("GET /v1/capabilities"), false)
  }
)

test("a stale panel cannot send to a replacement machine", managed, async (t) => {
  const server = await managedServer(t)
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const panel = await page(client.open, start("machines"))
  server.pages.get("/v1/info").machineId = "replacement"
  const result = await finish(client.open, action(panel, "Turn Off"))
  assert.equal(result.reason, "unconfirmed")
  assert.deepEqual(mutations(server), [])
})

test(
  "closing the client cancels an outstanding settings write and invalidates the poll",
  {
    ...managed,
    timeout: 10000
  },
  async (t) => {
    const started = Promise.withResolvers()
    t.mock.method(globalThis, "fetch", (input, options) => {
      if (options.method !== "PUT") return loopback(input, options)
      started.resolve(options.signal)
      return new Promise((resolve, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), {
          once: true
        })
      })
    })
    const server = await managedServer(t)
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const panel = await page(client.open, start("machines"))
    const pending = await client.open(line(action(panel, "Turn Off")))
    assert.equal(pending.waiting, true)
    const signal = await started.promise
    assert.equal(signal.aborted, false)
    await client.close()
    assert.equal(signal.aborted, true)
    await assert.rejects(client.open(line({ task: pending.key })), { name: "AbortError" })
  }
)

async function confirmedChange({ client, server }, panel, title, target) {
  const request = action(panel, title)
  assert.equal(request.confirmed, true)
  assert.deepEqual(await client.open(line({ ...request, confirmed: false })), failure)
  assert.deepEqual(mutations(server), [])

  const result = await page(client.open, request)
  assert.deepEqual(mutations(server), [target])
  return result
}

for (const [tab, title, target] of [
  ["harnesses", "Rescan", "POST /v1/harnesses/rescan"],
  ["harnesses", "Check for Updates", "POST /v1/harnesses/check-updates"],
  ["updates", "Check for Updates", "POST /v1/harnesses/check-updates"]
]) {
  test(`${title} requires confirmation on the interactive ${tab} panel`, managed, async (t) => {
    const fixture = await interactiveHarness(t)
    const panel = await page(fixture.client.open, start(tab))
    await confirmedChange(fixture, panel, title, target)
  })
}

async function harnessDetails({ client }) {
  const root = await page(client.open, start("harnesses"))
  return page(client.open, action(root, "Details"))
}

test("Check for Updates requires confirmation in harness details", managed, async (t) => {
  const fixture = await interactiveHarness(t)
  const details = await harnessDetails(fixture)
  await confirmedChange(fixture, details, "Check for Updates", "POST /v1/harnesses/check-updates")
})

test(
  "installed harness updates require confirmation for the displayed version",
  managed,
  async (t) => {
    const fixture = await interactiveHarness(t)
    const details = await harnessDetails(fixture)
    const result = await confirmedChange(fixture, details, "Update", "POST /v1/harnesses/pi/update")
    assert.match(result.note, /Update requested/)
  }
)

test(
  "skill reads reject partial or malformed results before offering edits",
  managed,
  async (t) => {
    const path = "GET /v1/skills"
    const good = { dir: "/skills", skills: [] }
    const bad = Buffer.concat([
      Buffer.from('{"dir":"/'),
      Buffer.from([255]),
      Buffer.from('","skills":[]}')
    ])
    const rejected = [
      { status: 206, body: good },
      { status: 200, headers: { "Content-Type": "application/json" }, bytes: bad },
      {
        status: 200,
        headers: { "Content-Type": "text/plain" },
        bytes: Buffer.from(JSON.stringify(good))
      }
    ]
    let response
    const server = await managedServer(t, { routes: { [path]: () => response } })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    let request = start("skills")
    for (response of rejected) {
      const panel = await page(client.open, request)
      assert.deepEqual(
        panel.actions.map((button) => button.title),
        ["Retry"]
      )
      request = action(panel, "Retry")
    }
    response = { status: 200, body: good }
    const available = await page(client.open, request)
    assert.equal(available.groups[0].note, "No skills yet.")
    assert.deepEqual(mutations(server), [])
  }
)
