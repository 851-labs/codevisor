import assert from "node:assert/strict"
import { test } from "node:test"

import { computerPage, settingsComputers } from "./settings-computers.mjs"
import { harnessFleet } from "./settings-harness-fleet.mjs"

function laptop(id = "up", name = "Upstairs") {
  const info = { kind: "remote", id, machineId: id + "-db", version: "1" }
  const host = {
    ...info,
    name: () => host.label,
    label: name,
    info,
    writes: [],
    reads: [],
    harnesses: {
      async get(path) {
        host.reads.push(path)
        if (path === "info") return structuredClone(info)
        if (path === "harnesses?include=lifecycle") return host.catalog ?? []
        throw new Error("Unexpected request")
      },
      async write(...args) {
        host.writes.push(args)
        return { ok: true }
      }
    }
  }
  return host
}

function fixture(peers = [laptop()]) {
  const local = {
    info: { id: "mac", machineId: "mac-db", kind: "local" },
    async get() {
      return []
    },
    async write() {
      throw new Error("Unexpected local mutation")
    },
    refresh: () => {}
  }
  const flags = { confirmed: true }
  const connect = () => peers
  const confirmed = () => flags.confirmed
  return {
    local,
    peers,
    up: peers[0],
    flags,
    list: () => settingsComputers(local, connect, "harnesses", confirmed),
    open: harnessFleet(local, connect, confirmed)
  }
}

test("selected remote settings bind exact server and machine identities across fresh reads", async () => {
  const { list, up } = fixture()
  const host = list()[1]
  const target = await host.access()
  assert.equal(target.info.kind, "remote")
  assert.equal(target.authAvailable, false)
  await target.get("harnesses?include=lifecycle")
  await target.write("POST", "harnesses/rescan", {}, 200)
  assert.deepEqual(up.reads, ["info", "harnesses?include=lifecycle", "info"])
  assert.deepEqual(up.writes, [["POST", "harnesses/rescan", {}, 200]])
})

test("unknown names or conflicting IDs are rejected and duplicate names have distinct labels", () => {
  for (const peers of [
    [laptop("UP"), laptop("up")],
    [laptop("mac")],
    [laptop("u", "Bad\nName")],
    [laptop("u", "")],
    [laptop("u", "\ud800")],
    [{ ...laptop(), machineId: "MAC-db" }]
  ])
    assert.throws(fixture(peers).list)
  const { list } = fixture([
    laptop("a", "This Mac"),
    laptop("b", "This Mac (computer 2)"),
    laptop("c", "this mac")
  ])
  const names = list().map((computer) => computer.label.toLowerCase())
  assert.equal(names[0], "this mac")
  assert.equal(new Set(names).size, 4)
})

test("stale computers, versions, connections, incomplete confirmations and reassignments refuse writes", async () => {
  for (const mutate of [
    (f) => f.peers.pop(),
    (f) => (f.peers[0] = laptop()),
    (f) => (f.up.label = "Other"),
    (f) => (f.up.id = "new"),
    (f) => (f.up.machineId = "other"),
    (f) => (f.up.info.machineId = "other"),
    (f) => (f.up.info.version = "new"),
    (f) => (f.up.kind = "local"),
    (f) => (f.up.info.kind = "local"),
    (f) => (f.up.harnesses = laptop().harnesses),
    (f) => (f.local.info.machineId = "other"),
    (f) => (f.flags.confirmed = false)
  ]) {
    const f = fixture()
    const target = await f.list()[1].access()
    mutate(f)
    await assert.rejects(target.write("POST", "harnesses/rescan", {}, 200))
    assert.deepEqual(f.up.writes, [])
  }
})

test("changing the selected computer during an account response discards the result", async () => {
  const { up, list } = fixture()
  const host = list()[1]
  const target = await host.access()
  up.harnesses.get = async () => {
    up.label = "New name"
    return []
  }
  await assert.rejects(target.get("harnesses/claude-code/accounts"))
})

test("the remote account view cannot open an unscoped local sign-in or browser handoff", () => {
  const remote = fixture().list()[1]
  for (const page of [{ authPending: true }, { handoff: {} }, { browser: {} }])
    assert.throws(() => computerPage(remote, page, () => {}))
})

test("large catalogs page by computer and harness without loading an additional catalog", async () => {
  const { up, open } = fixture()
  up.catalog = Array.from({ length: 171 }, (_, n) => ({
    id: "tool" + n,
    name: "Tool " + n,
    enabled: true,
    readiness: { state: "ready" }
  }))
  const first = await open()
  const next = await first.actions.find((a) => a.title === "More").run()
  assert.equal(
    first.groups.reduce((n, g) => n + g.rows.length, 0),
    160
  )
  assert.equal(next.groups.at(-1).title, "Tool 170")
  assert.equal(next.back().groups[0].title, "Computers")
  assert.deepEqual(up.reads, ["info", "harnesses?include=lifecycle"])
})

test("a version change between the fleet and details requires a fresh selection", async () => {
  const { up, open } = fixture()
  up.catalog = [
    {
      id: "codex",
      name: "Codex",
      enabled: true,
      source: "registry",
      readiness: { state: "ready", version: "1.0.0" }
    }
  ]
  const page = await open()
  up.catalog[0].readiness.version = "2.0.0"
  await assert.rejects(page.groups[1].rows[0].actions[0].run())
  assert.equal(up.writes.length, 0)
})

test("a deep link from this Mac keeps its original machine when another one is connected", async () => {
  const { up, open } = fixture()
  const page = await open(undefined, "codex")
  assert.equal(page.title, "Harnesses")
  assert.equal(
    page.groups.some((g) => g.title === "Computers"),
    false
  )
  assert.deepEqual(up.reads, [])
})
