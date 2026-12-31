import assert from "node:assert/strict"
import { test } from "node:test"

import { machineKeys } from "./machine-keys.mjs"
import { machinesPanel } from "./settings-machines.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const secret = /account-id|peer-id|local-id|server-home|server-office|private-value/
const key = (n) => Buffer.alloc(32, n).toString("base64url")
function fixture(options = {}) {
  const info = { id: "server-home", cloudDeviceId: "local-id", machineId: "machine", kind: "local" }
  const home = {
    name: "Laptop",
    serverId: info.id,
    deviceId: info.cloudDeviceId,
    online: true,
    publicKey: key(1)
  }
  const peer = {
    name: "Office",
    serverId: "server-office",
    deviceId: "peer-id",
    online: true,
    publicKey: key(2)
  }
  const state = {
    data: {},
    saved: 0,
    calls: 0,
    account: { userId: "account-id", machines: [home, peer] },
    local: [home, peer].map((row, i) => ({
      id: row.serverId,
      name: row.name,
      isCurrent: i === 0,
      online: true
    }))
  }
  const api = {
    ...options,
    info,
    storage(name) {
      assert.equal(name, "machine-keys")
      return () => {
        const profile = structuredClone(state.data)
        return {
          profile,
          save() {
            if (state.full) throw new Error("private-value")
            if (!state.ignore) state.data = structuredClone(profile)
            state.saved++
          }
        }
      }
    },
    async get(path) {
      if (path === "info") return info
      assert.equal(path, "machines")
      return { machines: state.local }
    },
    async cloud(op, fields) {
      assert.equal(op, "machineKeys")
      assert.deepEqual(fields, {})
      state.calls++
      state.beforeRead?.()
      return structuredClone(state.account)
    },
    write() {
      assert.fail("unexpected server mutation")
    }
  }
  const keys = machineKeys(api)
  return {
    api,
    home,
    peer,
    keys,
    state,
    service: settingsService({ machines: machinesPanel }, api)
  }
}

const action = (item, title) => item.actions.find((a) => a.title === title)
async function details(f) {
  const list = await load(f.service, { ...open, tab: "machines" })
  const item = list.groups.flatMap((group) => group.rows).find((r) => r.title === "Office")
  return load(f.service, click(list, action(item, "Details").id))
}
async function review(f) {
  const detail = await details(f)
  return load(f.service, click(detail, action(detail, "Machine Key…").id))
}
async function trust(f) {
  const result = await review(f)
  assert.equal(result.groups[0].rows[0].value, "Trusted")
  assert.doesNotMatch(JSON.stringify(result), secret)
  assert.ok(!JSON.stringify(result).includes(f.peer.publicKey))
  assert.equal(f.state.saved, 1)
  return result
}

test("a personal Mac records only digests, only when the user inspects a remote machine key", async () => {
  const f = fixture()
  assert.ok(action(await details(f), "Machine Key…"))
  assert.equal(f.state.calls, 0)
  assert.equal(f.state.saved, 0)
  const result = await trust(f)
  assert.equal(result.groups[0].rows.length, 2)
  assert.match(result.groups[0].rows[1].detail, /^([a-f0-9]{8} ){7}[a-f0-9]{8}$/)
  assert.match(JSON.stringify(f.state.data), /^\{"[0-9a-f]{64}":"[0-9a-f]{64}"\}$/)
  const reopened = machineKeys(f.api)
  const peer = await reopened.inspect(f.peer.serverId)
  assert.deepEqual(await reopened.connected(peer), peer)
  assert.equal(f.state.saved, 1)
})

test("a rotated key remains blocked until the exact change is confirmed once", async () => {
  const f = fixture()
  const prior = await trust(f)
  const active = await f.keys.inspect(f.peer.serverId)
  f.peer.publicKey = key(3)
  await assert.rejects(f.keys.connected(active))
  const replacement = await f.keys.inspect(f.peer.serverId)
  await assert.rejects(f.keys.connected(replacement))
  const next = await review(f)
  const rows = next.groups[0].rows
  assert.equal(rows[0].value, "Key changed")
  assert.equal(rows[1].detail, prior.groups[0].rows[1].detail)
  assert.notEqual(rows[1].detail, rows[2].detail)
  const button = action(next, "Trust New Key")
  assert.match(button.confirm, /Office/)
  assert.deepEqual(f.service(line(click(next, button.id))), rejected)
  assert.equal(f.state.saved, 1)
  const input = click(next, button.id, { confirmed: true })
  const accepted = await load(f.service, input)
  assert.equal(accepted.groups[0].rows[0].value, "Trusted")
  assert.equal(f.state.saved, 2)
  assert.deepEqual(f.service(line(input)), rejected)
  await assert.rejects(f.keys.connected(active))
  const current = await f.keys.inspect(f.peer.serverId)
  assert.equal((await f.keys.connected(current)).publicKey, key(3))
})

for (const [label, change] of [
  ["account", (f) => (f.state.account.userId = "changed")],
  ["public key", (f) => (f.peer.publicKey = key(7))],
  ["connection", (f) => (f.peer.online = false)],
  ["remote server", (f) => (f.peer.serverId = "replacement")],
  ["remote device", (f) => (f.peer.deviceId = "changed")],
  ["local device", (f) => (f.api.info.cloudDeviceId = "changed")],
  ["home server", (f) => (f.home.serverId = "replacement")],
  ["name", (f) => (f.peer.name = "Other")],
  ["local list", (f) => f.state.local.pop()],
  ["stored key", (f) => (f.state.data = {})],
  ["disk access", (f) => (f.state.full = true)]
]) {
  test("confirmation rechecks the " + label + " before replacing a trusted key", async () => {
    const f = fixture()
    await trust(f)
    f.peer.publicKey = key(3)
    const next = await review(f)
    change(f)
    const before = structuredClone(f.state.data)
    const result = await load(
      f.service,
      click(next, action(next, "Trust New Key").id, { confirmed: true })
    )
    assert.match(result.note, /verify/)
    assert.doesNotMatch(JSON.stringify(result), secret)
    assert.deepEqual(f.state.data, before)
    assert.equal(f.state.saved, 1)
  })
}

test("account profiles never share a machine pin even when the device IDs match", async () => {
  const f = fixture()
  await trust(f)
  const original = await f.keys.inspect(f.peer.serverId)
  f.state.account.userId = "other"
  f.peer.publicKey = key(8)
  const other = await f.keys.inspect(f.peer.serverId)
  assert.equal(other.saved, undefined)
  await assert.rejects(f.keys.connected(other))
  await f.keys.accept(other, async () => {})
  assert.equal(Object.keys(f.state.data).length, 2)
  f.state.account.userId = "account-id"
  await assert.rejects(f.keys.connected(original))
  assert.equal((await f.keys.inspect(f.peer.serverId)).saved, original.fingerprint)
})

test("a missing, ambiguous, ephemeral or malformed identity cannot populate the pin profile", async () => {
  for (const bad of [
    (f) => f.state.account.machines.shift(),
    (f) => (f.state.account.userId = null),
    (f) => (f.home.online = false),
    (f) => (f.peer.publicKey = key(0)),
    (f) => (f.peer.publicKey = key(1) + "="),
    (f) => (f.peer.publicKey = "!"),
    (f) => (f.peer.publicKey = undefined),
    (f) => (f.peer.ephemeral = { provider: "demo" }),
    (f) => f.state.account.machines.push({ ...f.peer, serverId: "other" }),
    (f) => f.state.account.machines.push({ ...f.peer, deviceId: "different" }),
    (f) => (f.state.data = { bad: "private-value" }),
    (f) => (f.state.ignore = true),
    (f) =>
      (f.state.beforeRead = () => {
        if (f.state.calls === 2) f.peer.publicKey = key(10)
      })
  ]) {
    const f = fixture()
    bad(f)
    const before = structuredClone(f.state.data)
    const result = await review(f)
    assert.match(result.note, /verify/)
    assert.deepEqual(f.state.data, before)
    assert.doesNotMatch(JSON.stringify(result), secret)
  }
})

test("read-only connections, offline local accounts and the local machine never offer trust changes", async () => {
  for (const absent of ["storage", "write", "cloud"]) {
    const f = fixture()
    delete f.api[absent]
    const page = await machinesPanel(f.api)
    for (const row of page.groups.slice(0, 2).flatMap((g) => g.rows)) {
      const detail = await action(row, "Details").run()
      assert.ok(!detail.actions?.some((a) => a.title === "Machine Key…"))
    }
    assert.equal(f.state.calls, 0)
  }
  const f = fixture()
  const local = (await machinesPanel(f.api)).groups[0].rows[0]
  assert.ok(!(await action(local, "Details").run()).actions.some((a) => a.title === "Machine Key…"))
})

function checkFixture(hook = () => {}) {
  const calls = []
  const controller = new AbortController()
  const f = fixture({
    signal: controller.signal,
    connect({ target, signal }) {
      assert.equal(signal, controller.signal)
      assert.deepEqual(target.serverId, f.peer.serverId)
      calls.push("open")
      return {
        async get(path) {
          calls.push(path)
          const server = {
            kind: "local",
            machineId: "remote",
            cloudDeviceId: f.peer.deviceId,
            id: f.peer.serverId,
            platform: "linux",
            version: "1.4.2-alpha.19",
            name: "private-value"
          }
          hook({ f, server, controller })
          return server
        },
        close() {
          calls.push("close")
        }
      }
    }
  })
  return { ...f, calls, controller }
}

test("checking a connected machine is explicit, closes the connection and projects safe fields only", async () => {
  const f = checkFixture()
  const page = await trust(f)
  assert.deepEqual(f.calls, [])
  const input = click(page, action(page, "Check Connection").id)
  const result = await load(f.service, input)
  assert.deepEqual(f.calls, ["open", "info", "close"])
  assert.equal(f.state.saved, 1)
  assert.deepEqual(
    result.groups[1].rows.map((r) => r.value),
    ["Verified", "Linux", "1.4.2-alpha.19"]
  )
  assert.doesNotMatch(JSON.stringify(result), secret)
  assert.deepEqual(f.service(line(input)), rejected)
  assert.equal(f.calls.length, 3)
})

test("checking is hidden while offline and while a replacement key awaits confirmation", async () => {
  const f = checkFixture()
  await trust(f)
  f.peer.online = f.state.local[1].online = false
  assert.equal(action(await review(f), "Check Connection"), undefined)
  f.peer.online = f.state.local[1].online = true
  f.peer.publicKey = key(7)
  assert.equal(action(await review(f), "Check Connection"), undefined)
  assert.deepEqual(f.calls, [])
})

test("a stale key or roster never opens a socket", async () => {
  for (const change of [
    (f) => {
      f.state.local.pop()
    },
    (f) => {
      f.peer.publicKey = key(5)
    },
    (f) => {
      f.state.account.userId = "other"
    },
    (f) => f.controller.abort()
  ]) {
    const f = checkFixture()
    const page = await trust(f)
    change(f)
    const checked = await load(f.service, click(page, action(page, "Check Connection").id))
    assert.deepEqual(checked.groups, [])
    assert.deepEqual(f.calls, [])
  }
})

test("a server or account switch during the check cannot surface an old success", async () => {
  for (const hook of [
    ({ server }) => {
      server.cloudDeviceId = "foreign"
    },
    ({ server }) => {
      server.id = "different"
    },
    ({ server }) => {
      server.machineId = "machine"
    },
    ({ server }) => {
      delete server.machineId
    },
    ({ server }) => {
      server.kind = "invalid"
    },
    ({ f }) => {
      f.peer.publicKey = key(4)
    },
    ({ f }) => {
      f.state.local.pop()
    },
    ({ f }) => {
      f.state.account.userId = "new-account"
    },
    ({ controller }) => controller.abort(),
    () => {
      throw new Error("private-value")
    }
  ]) {
    const f = checkFixture(hook)
    const page = await trust(f)
    const checked = await load(f.service, click(page, action(page, "Check Connection").id))
    assert.deepEqual(checked.groups, [])
    assert.deepEqual(f.calls, ["open", "info", "close"])
    assert.doesNotMatch(JSON.stringify(checked), secret)
    assert.ok(action(checked, "Try Again"))
  }
})
