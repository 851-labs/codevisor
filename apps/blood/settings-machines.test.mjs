import assert from "node:assert/strict"
import { test } from "node:test"

import { machinesPanel } from "./settings-machines.mjs"

const local = { id: "server-home", name: "Studio", os: "darwin", online: true, isCurrent: true }
const remote = {
  id: "cloud:device-build",
  name: "Build Box",
  os: "linux",
  online: false,
  lastSeen: "2026-07-10T09:45:00.000Z",
  isCurrent: false,
  addedBy: "Laptop"
}
const sandbox = {
  ...remote,
  id: "server-temp",
  name: "Temporary",
  ephemeral: { provider: "local", ownerDeviceId: "owner-mac" }
}

function fixture() {
  const info = {
    kind: "local",
    id: local.id,
    machineId: "instance-home",
    cloudDeviceId: "device-home",
    name: local.name,
    platform: "darwin",
    icon: "macstudio",
    version: "1.2.3",
    arch: "arm64"
  }
  const state = {
    machines: [local, remote],
    server: { ...info },
    permission: "allowed",
    reads: [],
    writes: [],
    refreshes: 0,
    reply: undefined
  }
  const api = {
    info,
    async get(path) {
      state.reads.push(path)
      if (path === "info") return state.server
      if (path === "machines") return { machines: state.machines }
      if (path === "cloud/local-network") return { permission: state.permission }
      throw new Error("Unexpected request")
    },
    async write(...args) {
      state.writes.push(args)
      if (state.reply instanceof Error) throw state.reply
      return state.reply
    },
    refresh() {
      state.refreshes++
    }
  }
  return { api, state }
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function row(page, title) {
  return rows(page).find((item) => item.title === title)
}

function action(item, title) {
  return item.actions?.find((choice) => choice.title === title)
}

function network(page) {
  return page.groups.find((group) => group.title === "Network")
}

function disconnect(page) {
  return action(row(page, remote.name), "Disconnect")
}

test("read-only navigation uses just the local roster and exposes persistent machine details", async () => {
  const { api, state } = fixture()
  api.write = undefined
  state.machines = [sandbox, remote, local]
  const page = await machinesPanel(api)
  assert.deepEqual(
    rows(page).map((item) => item.title),
    ["Studio", "Build Box", "Connect over LAN"]
  )
  assert.equal(row(page, "Studio").symbol, "macstudio")
  assert.match(row(page, "Studio").detail, /This Mac/)
  assert.equal(row(page, "Build Box").value, "Offline")
  assert.match(row(page, "Build Box").detail, /Linux/)
  assert.equal(disconnect(page), undefined)
  assert.equal(row(page, "Connect over LAN").actions, undefined)

  const home = await action(row(page, "Studio"), "Details").run({})
  assert.equal(row(home, "Architecture").value, "arm64")
  assert.equal(row(home, "Server version").value, "1.2.3")
  const peer = await action(row(await home.back(), "Build Box"), "Details").run({})
  assert.equal(row(peer, "Last seen").value, "2026-07-10 09:45 UTC")
  assert.equal(row(peer, "Added by").detail, "Laptop")
  assert.doesNotMatch(JSON.stringify([page, home, peer]), /server-home|device-|instance-|owner-/)

  state.machines = [local, { ...remote, online: true }]
  const updated = await action(await peer.back(), "Refresh").run({})
  assert.equal(row(updated, "Build Box").value, "Online")
  assert.deepEqual(state.reads, ["machines", "machines"])
})

test("unverified lists offer a read-only retry and recover when the server lists just itself", async () => {
  const { api, state } = fixture()
  for (const machines of [
    [],
    [remote],
    [{ ...local, isCurrent: false }],
    [{ ...local, online: false }],
    [local, { ...remote, isCurrent: true }],
    [local, { ...remote, id: "cloud:device-home" }],
    [local, remote, { ...remote, id: "cloud:DEVICE-BUILD" }],
    [local, { ...remote, id: "../other" }],
    [local, { ...remote, online: "false" }]
  ]) {
    state.machines = machines
    const page = await machinesPanel(api)
    assert.equal(rows(page).length, 0)
    assert.match(page.note, /verify/)
  }
  const failed = await machinesPanel(api)
  state.machines = [local]
  const recovered = await action(failed, "Try Again").run({})
  assert.match(recovered.groups.find((group) => group.title === "Codevisor Cloud").note, /No other/)
  assert.deepEqual(state.writes, [])
})

test("private or ambiguous labels never identify a disconnect target", async () => {
  const { api, state } = fixture()
  state.machines = [
    local,
    remote,
    { ...remote, id: "other", name: "BUILD BOX" },
    {
      ...remote,
      id: "server-hidden",
      name: "https://example.invalid/hidden",
      addedBy: "/hidden/path",
      os: "hidden",
      lastSeen: "hidden",
      accessKey: "hidden"
    }
  ]
  const page = await machinesPanel(api)
  for (const item of rows(page)) assert.equal(action(item, "Disconnect"), undefined)
  const hidden = await action(row(page, "Codevisor Cloud"), "Details").run({})
  assert.doesNotMatch(JSON.stringify([page, hidden]), /hidden|example\.invalid/)
})

test("a confirmed disconnect uses the encoded selected ID and the returned machine list", async () => {
  const { api, state } = fixture()
  const page = await machinesPanel(api)
  const remove = disconnect(page)
  assert.equal(remove.run, undefined)
  assert.equal(remove.destructive, true)
  assert.match(remove.confirm, /Build Box/)
  assert.equal(action(row(page, "Studio"), "Disconnect"), undefined)
  assert.deepEqual(state.writes, [])

  state.reply = { machines: [local] }
  const next = await remove.change({ id: local.id, path: "other" })
  assert.deepEqual(state.writes, [["DELETE", "machines/cloud%3Adevice-build", undefined, 200]])
  assert.equal(state.refreshes, 1)
  assert.equal(row(next, remote.name), undefined)
  assert.equal(row(next, local.name).value, "Online")
})

test("disconnect rechecks server ownership, identity, visibility and status before writing", async () => {
  const { api, state } = fixture()
  const remove = disconnect(await machinesPanel(api))
  for (const machines of [
    [local],
    [local, { ...remote, id: "other" }],
    [local, { ...remote, name: "Other" }],
    [local, { ...remote, os: "darwin" }],
    [local, { ...remote, online: true }],
    [local, { ...remote, ephemeral: sandbox.ephemeral }],
    [local, remote, { ...remote, id: "another" }]
  ]) {
    state.machines = machines
    await assert.rejects(remove.change({}), /machine list changed/)
  }
  state.machines = [local, remote]
  state.server.cloudDeviceId = "replacement"
  await assert.rejects(remove.change({}), /machine list changed/)
  state.server.cloudDeviceId = api.info.cloudDeviceId
  api.info.machineId = "replacement"
  await assert.rejects(remove.change({}), /machine list changed/)
  assert.deepEqual(state.writes, [])
  assert.equal(state.refreshes, 0)
})

test("failed and unconfirmed disconnects never display transport details or claim success", async () => {
  for (const reply of [new Error("hidden"), { machines: [local, remote] }, {}]) {
    const { api, state } = fixture()
    state.reply = reply
    const remove = disconnect(await machinesPanel(api))
    await assert.rejects(remove.change({}), (error) => {
      assert.match(error.message, /confirm the disconnect/)
      assert.doesNotMatch(error.message, /hidden/)
      return true
    })
    assert.equal(state.writes.length, 1)
  }
})

test("only explicit LAN choices write, and only enabling automatic routing checks macOS access", async () => {
  const { api, state } = fixture()
  const page = await machinesPanel(api)
  const lan = row(page, "Connect over LAN")
  assert.equal(lan.checked, undefined)
  const enable = action(lan, "Turn On")
  assert.match(enable.confirm, /network access/)
  assert.deepEqual(state.reads, ["machines"])
  assert.deepEqual(state.writes, [])

  state.reply = { pathPolicy: "auto" }
  state.permission = "denied"
  const denied = await enable.change({ allowed: "false" })
  assert.match(network(denied).note, /System Settings/)
  state.reply = { pathPolicy: "relay-only" }
  const off = await action(row(denied, "Connect over LAN"), "Turn Off").change({})
  assert.match(network(off).note, /relay connections only/)
  assert.equal(state.reads.filter((path) => path === "cloud/local-network").length, 1)
  assert.deepEqual(state.writes, [
    ["PUT", "cloud/direct-paths", { allowed: true }, 200],
    ["PUT", "cloud/direct-paths", { allowed: false }, 200]
  ])
  assert.equal(state.refreshes, 2)
})

test("LAN receipts distinguish an inactive tunnel from a server override or unavailable permission", async () => {
  const { api, state } = fixture()
  state.permission = "unavailable"
  const enable = action(row(await machinesPanel(api), "Connect over LAN"), "Turn On")
  for (const [reply, notice] of [
    [{}, /No active connection policy/],
    [{ pathPolicy: "relay-only" }, /relay connections only/],
    [{ pathPolicy: "direct-only" }, /direct connections only/],
    [{ pathPolicy: "auto" }, /couldn’t be verified/]
  ]) {
    state.reply = reply
    assert.match(network(await enable.change({})).note, notice)
  }
  state.reply = new Error("hidden")
  await assert.rejects(enable.change({}), /^Error: Couldn’t confirm the LAN setting\./)
})

test("More and Back keep every remote within the page row budget without writes", async () => {
  const { api, state } = fixture()
  const peers = Array.from({ length: 201 }, (_, i) => ({
    ...remote,
    id: `server-${i}`,
    name: `Computer ${i}`
  }))
  state.machines = [local, ...peers]
  const first = await machinesPanel(api)
  const second = await action(first, "More").run({})
  assert.ok(rows(first).length <= 200 && rows(second).length <= 200)
  const names = [first, second].flatMap((page) =>
    page.groups.find((group) => group.title === "Codevisor Cloud").rows.map((item) => item.title)
  )
  assert.deepEqual(
    names,
    peers.map((peer) => peer.name)
  )
  assert.equal(row(await second.back(), "Computer 0").value, "Offline")
  assert.deepEqual(state.writes, [])
})

test("observing machine reachability reads only the roster and leaves drill-ins alone", async () => {
  const { api, state } = fixture()
  const page = await machinesPanel(api)
  assert.equal(await page.observe(), undefined)
  const details = await action(row(page, "Build Box"), "Details").run({})
  assert.equal(details.observe, undefined)
  state.machines = [local, { ...remote, online: true }]
  const changed = await page.observe()
  assert.equal(row(changed, "Build Box").value, "Online")
  assert.equal(await changed.observe(), undefined)
  assert.deepEqual(state.reads, Array(4).fill("machines"))
  assert.deepEqual(state.writes, [])
})
