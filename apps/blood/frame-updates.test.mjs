import assert from "node:assert/strict"
import test from "node:test"

import { showsUpdates } from "./frame-actions.mjs"
import { frameData } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const values = { worktree: [true], updates: [true], size: "1280x820", scale: "1" }
const idle = { state: "idle", harnessIds: [] }
const report = {
  count: 1,
  installing: false,
  items: [
    { id: "codex", name: "Codex", installed: "1.0", latest: "1.1", available: true, active: false }
  ]
}

function catalog() {
  return [
    {
      id: "codex",
      name: "Codex",
      updateInfo: {
        installedVersion: "1.0",
        latestVersion: "1.1",
        updateAvailable: true,
        releaseNotes: "internal"
      },
      accounts: [{ id: "private" }],
      lifecycle: { phase: "idle", error: "local error" }
    }
  ]
}

async function verified(t, fixture, options = {}) {
  const client = await worktree(fixture.root, { reportUpdates: true, ...options })
  t.after(() => client.close())
  return { ...client, snapshot: { ...client.snapshot, updates: await client.initialUpdates } }
}

test("only explicit reports, palettes and visible sidebars need update discovery", () => {
  for (const size of ["420x320", "719x820", "invalid"]) assert.equal(showsUpdates({ size }), false)
  for (const size of ["720x320", "1280x820"]) assert.equal(showsUpdates({ size }), true)
  assert.equal(showsUpdates({ size: "1280x820", "hide-sidebar": true }), false)
  assert.equal(showsUpdates({ size: "1280x820", tab: "archive:old" }), false)
  for (const flag of ["updates", "palette", "sidebar-drawer"]) {
    assert.equal(showsUpdates({ size: "420x320", [flag]: [true] }), true)
  }
})

test("an ordinary worktree reader without updates makes no catalog or run requests", async (t) => {
  const fixture = await localServer(t)
  const client = await verified(t, fixture, { reportUpdates: false })
  assert.equal(client.snapshot.has_updates, undefined)
  await assert.rejects(client.open("@updates"))
})

test("worktree reports use lifecycle discovery and remain read-only through explicit refresh", async (t) => {
  let calls = 0
  const fixture = await localServer(t, {
    routes: {
      "GET /v1/harnesses?include=lifecycle": () => ({
        status: 200,
        body: ++calls === 1 ? catalog() : []
      }),
      "GET /v1/updates/run": () => ({ status: 200, body: idle })
    }
  })
  const client = await verified(t, fixture)
  assert.equal(client.snapshot.has_updates, true)
  assert.deepEqual(client.snapshot.updates, report)
  const refreshed = await client.open("@updates")
  assert.deepEqual(refreshed, {
    route: "@updates",
    ok: true,
    updates: { count: 0, installing: false, items: [] }
  })
  assert.deepEqual(client.snapshot.updates, report)
  assert.equal(calls, 2)
  assert.deepEqual(fixture.prompts, [])
})

test("missing update coordination on older servers still permits verified local versions", async (t) => {
  const fixture = await localServer(t, {
    routes: { "GET /v1/updates/run": () => ({ status: 404, body: {} }) }
  })
  fixture.pages.set("/v1/harnesses", catalog())
  const client = await verified(t, fixture)
  assert.deepEqual(client.snapshot.updates, report)
})

test("malformed and oversized reports do not block navigation or pretend to be empty", async (t) => {
  const fixture = await localServer(t)
  fixture.pages.set("/v1/harnesses", [{ ...catalog()[0], name: "" }])
  fixture.pages.set("/v1/updates/run", idle)
  const client = await verified(t, fixture)
  assert.equal(client.snapshot.has_updates, true)
  assert.equal(client.snapshot.updates, undefined)
  assert.ok(client.snapshot.workspaces.length)
  await assert.rejects(frameData(values, client.snapshot, client.open), /No verified/)
  fixture.pages.set("/v1/harnesses", [{ ...catalog()[0], notes: "x".repeat(2 ** 21) }])
  await assert.rejects(client.open("@updates"), /too large/)
  fixture.pages.set("/v1/harnesses", catalog())
  assert.deepEqual((await client.open("@updates")).updates, report)
})

test("a replaced installation cannot supply a new report during or after refresh", async (t) => {
  let calls = 0
  const fixture = await localServer(t, {
    routes: {
      "GET /v1/harnesses?include=lifecycle": (_, { info }) => {
        if (++calls === 2) info.machineId = "replaced"
        return { status: 200, body: catalog() }
      }
    }
  })
  fixture.pages.set("/v1/updates/run", idle)
  const client = await verified(t, fixture)
  await assert.rejects(client.open("@updates"), /changed/)
  await assert.rejects(client.open("@updates"), /changed/)
  assert.equal(calls, 2)
})

test("update frames show the launch report and decline refresh or conflicting actions", async (t) => {
  const fixture = await localServer(t)
  fixture.pages.set("/v1/harnesses", catalog())
  fixture.pages.set("/v1/updates/run", idle)
  const client = await verified(t, fixture, { frame: values })
  const frame = await frameData(values, client.snapshot, client.open)
  assert.equal(frame.updates, true)
  assert.deepEqual(frame.navigation.updates, report)
  await assert.rejects(client.open("@updates"))
  for (const conflict of [
    { worktree: undefined },
    { updates: [true, true] },
    { palette: [true] },
    { archive: [true] },
    { inspector: true },
    { models: true },
    { lightbox: [true] },
    { "draft-stdin": true }
  ]) {
    await assert.rejects(frameData({ ...values, ...conflict }, client.snapshot, client.open))
  }
})

test("missing coordination is distinct from a rejected, interrupted or invalid updates response", async (t) => {
  let result = { status: 403, body: {} }
  const fixture = await localServer(t, {
    routes: { "GET /v1/updates/run": () => result }
  })
  fixture.pages.set("/v1/harnesses", catalog())
  const client = await verified(t, fixture)
  assert.ok(client.snapshot.workspaces.length)
  assert.equal(client.snapshot.updates, undefined)
  for (const reply of [
    { status: 403, body: {} },
    { status: 500, body: {} },
    { status: 201, body: idle },
    { status: 200, body: null },
    { status: 200, bytes: Buffer.from("{") },
    { status: 200, body: { ...idle, metadata: "z".repeat(128 * 1024) } },
    { disconnect: true }
  ]) {
    result = reply
    await assert.rejects(client.open("@updates"))
  }
  result = { status: 200, body: idle }
  assert.deepEqual((await client.open("@updates")).updates, report)
})
