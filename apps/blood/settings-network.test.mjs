import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { localProfile } from "./mac/profile.mjs"
import { networkPreference } from "./settings-network.mjs"
import {
  action,
  failure,
  finish,
  line,
  mutations,
  page,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const mac = { skip: process.platform === "win32" }
const path = "PUT /v1/cloud/direct-paths"
const probe = "GET /v1/cloud/local-network"

async function fixture(t) {
  const calls = []
  const permission = { permission: "allowed" }
  const settings = { response: undefined }
  const server = await managedServer(t, {
    routes: {
      [path]: (body) => {
        calls.push(body)
        const policy = body.allowed ? "auto" : "relay-only"
        return settings.response ?? { status: 200, body: { pathPolicy: policy } }
      },
      [probe]: () => ({ status: 200, body: permission })
    }
  })
  async function connect(mode = "interactive") {
    const client = await managedClient(server.home, mode)
    t.after(() => client.close())
    return client.open
  }
  async function restart() {
    const bootId = randomUUID()
    const root = join(server.home, ".codevisor", "data")
    for (const name of [
      "server-port.json",
      "server-startup.json",
      "codevisor-server.sqlite.server-owner.json"
    ]) {
      const file = join(root, name)
      const current = JSON.parse(await readFile(file, "utf8"))
      await writeFile(file, JSON.stringify({ ...current, bootId }) + "\n")
    }
    server.pages.get("/v1/health").bootId = bootId
  }
  return { server, calls, permission, settings, connect, restart }
}

function group(panel) {
  const network = panel.groups.find((item) => item.title === "Network")
  assert.ok(network)
  return network
}

function toggle(panel) {
  const control = group(panel).rows[0]
  assert.equal(control.title, "Connect over LAN")
  return control
}

test(
  "Mac LAN settings wait for consent, expose the saved switch and detect permission changes",
  mac,
  async (t) => {
    const f = await fixture(t)
    const open = await f.connect()
    const first = await page(open, start("machines"))
    assert.equal(toggle(first).checked, undefined)
    const setup = action(first, "Set Up…")
    assert.equal(setup.confirmed, true)
    assert.deepEqual(await open(line({ ...setup, confirmed: false })), failure)
    assert.deepEqual(f.calls, [])
    assert.ok(!f.server.requests.includes(probe))
    const fresh = await page(open, start("machines"))
    f.permission.permission = "denied"
    const saved = await page(open, action(fresh, "Set Up…"))
    assert.equal(toggle(saved).checked, true)
    assert.equal(group(saved).rows[1].network_privacy, true)
    assert.match(group(saved).rows[1].detail, /node/)
    assert.deepEqual(f.calls, [{ allowed: true }])
    f.permission.permission = "allowed"
    const watch = await finish(open, { watch: saved.token })
    assert.equal(watch.ok, true)
    assert.equal(group(watch.panel).rows.length, 1)
    const disabled = await page(open, action(watch.panel, "Turn Off"))
    assert.equal(toggle(disabled).checked, false)
    assert.match(group(disabled).note, /relay/)
    assert.deepEqual(f.calls, [{ allowed: true }, { allowed: false }])
    const queries = f.server.requests.filter((item) => item === probe).length
    const next = await page(open, start("machines"))
    assert.equal(toggle(next).checked, false)
    assert.equal(f.server.requests.filter((item) => item === probe).length, queries)
  }
)

test(
  "LAN preference is reapplied once per verified restart and never by a read-only connection",
  mac,
  async (t) => {
    const f = await fixture(t)
    const open = await f.connect()
    const first = await page(open, start("machines"))
    await page(open, action(first, "Set Up…"))
    await f.connect()
    assert.deepEqual(f.calls, [{ allowed: true }])
    await f.restart()
    f.server.requests.length = 0
    const browse = await f.connect("read-only")
    const readOnly = await page(browse, start("machines"))
    assert.equal(toggle(readOnly).actions.length, 0)
    assert.deepEqual(mutations(f.server), [])
    assert.ok(!f.server.requests.includes(probe))
    const again = await f.connect()
    assert.deepEqual(f.calls, [{ allowed: true }, { allowed: true }])
    assert.ok(!f.server.requests.includes(probe))
    const active = await page(again, start("machines"))
    assert.equal(toggle(active).checked, true)
    await page(again, action(active, "Turn Off"))
    await f.restart()
    await f.connect()
    assert.deepEqual(f.calls, [
      { allowed: true },
      { allowed: true },
      { allowed: false },
      { allowed: false }
    ])
  }
)

test(
  "another window cannot commit an earlier LAN action or copy it to a different machine identity",
  mac,
  async (t) => {
    const f = await fixture(t)
    const left = await f.connect()
    const right = await f.connect()
    const a = await page(left, start("machines"))
    const b = await page(right, start("machines"))
    await page(left, action(a, "Turn Off"))
    assert.equal((await finish(right, action(b, "Set Up…"))).ok, false)
    assert.deepEqual(f.calls, [{ allowed: false }])
    f.server.pages.get("/v1/info").cloudDeviceId = "new-registration"
    await f.restart()
    const other = await f.connect()
    assert.equal(toggle(await page(other, start("machines"))).checked, undefined)
    assert.deepEqual(f.calls, [{ allowed: false }])
  }
)

test(
  "the switch is separate from the server policy and relay-only never probes a LAN",
  mac,
  async (t) => {
    const f = await fixture(t)
    f.settings.response = { status: 200, body: { pathPolicy: "relay-only" } }
    const open = await f.connect()
    const first = await page(open, start("machines"))
    const next = await page(open, action(first, "Set Up…"))
    assert.equal(toggle(next).checked, true)
    assert.match(group(next).note, /relay connections only/)
    assert.ok(!f.server.requests.includes(probe))
    f.settings.response = { status: 200, body: { pathPolicy: "direct-only" } }
    const disabled = await page(open, action(next, "Turn Off"))
    assert.equal(toggle(disabled).checked, false)
    assert.match(group(disabled).note, /direct connections only/)
  }
)

test("a lost turn-off receipt prevents an older opt-in from being replayed", mac, async (t) => {
  const f = await fixture(t)
  const open = await f.connect()
  const first = await page(open, start("machines"))
  const enabled = await page(open, action(first, "Set Up…"))
  f.settings.response = { status: 200, body: { pathPolicy: "wrong" } }
  assert.equal((await finish(open, action(enabled, "Turn Off"))).reason, "unconfirmed")
  await f.restart()
  const next = await f.connect()
  const pending = await page(next, start("machines"))
  assert.equal(toggle(pending).checked, undefined)
  assert.match(group(pending).note, /hasn’t been confirmed/)
  assert.deepEqual(f.calls, [{ allowed: true }, { allowed: false }])
})

test(
  "the private LAN lock rejects concurrent changes and stale machine identity before sending",
  mac,
  async (t) => {
    const { server } = await fixture(t)
    const info = { ...server.pages.get("/v1/info") }
    const current = { ...info }
    const storage = (name) => localProfile(server.home, name)
    const network = networkPreference({
      mode: "interactive",
      storage,
      record: server.record,
      info,
      checkMachine: async () => current
    })
    const release = storage("lan-preference")().acquire()
    let count = 0
    async function change() {
      count++
      return {}
    }
    try {
      await assert.rejects(network.apply(undefined, true, change))
    } finally {
      release()
    }
    current.cloudDeviceId = "other"
    await assert.rejects(network.apply(undefined, true, change))
    assert.equal(count, 0)
  }
)

test("a missing policy is distinct from an invented server policy", mac, async (t) => {
  const f = await fixture(t)
  f.settings.response = { status: 200, body: {} }
  const open = await f.connect()
  const first = await page(open, start("machines"))
  const enabled = await page(open, action(first, "Set Up…"))
  assert.equal(toggle(enabled).checked, true)
  assert.match(group(enabled).note, /no active connection policy/)
  assert.ok(!f.server.requests.includes(probe))
  f.settings.response = { status: 200, body: { pathPolicy: "inactive" } }
  assert.equal((await finish(open, action(enabled, "Turn Off"))).reason, "unconfirmed")
  assert.equal(toggle(await page(open, start("machines"))).checked, undefined)
})
