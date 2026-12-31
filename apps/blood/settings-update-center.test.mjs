import assert from "node:assert/strict"
import { test } from "node:test"

import { machineUpdateCenter } from "./settings-update-center.mjs"
import { checkedAt, computer, ready, run } from "./update-center-fixture.mjs"

function button(target, title) {
  return target.actions?.find((item) => item.title === title)
}
function server(page, n = 1) {
  return page.groups[n].rows[0]
}
function update(page, n = 1) {
  return button(server(page, n), "Update")
}
function runs(host) {
  return host.writes.filter((item) => item.path === "updates/run")
}
function setup(peers = [computer()], localItems = []) {
  const home = computer("this-mac", "This Mac", localItems)
  const flags = { confirmed: true, tick: 0 }
  const open = machineUpdateCenter(
    home,
    () => peers,
    () => flags.confirmed,
    () => flags.tick
  )
  async function check() {
    const initial = await open()
    return button(initial, "Check for Updates").change()
  }
  return { home, peers, up: peers[0], flags, open, check }
}

test("the first view and quiet refresh read status only, never provider services", async () => {
  const { up, home, open } = setup()
  const page = await open()
  assert.deepEqual(
    page.groups.map((g) => g.title),
    ["This Mac", "Upstairs"]
  )
  assert.equal(page.updating, false)
  assert.match(server(page, 0).detail, /Codevisor app/)
  assert.equal(server(page).value, "0.45.1")
  assert.equal(update(page), undefined)
  assert.equal(await page.observe(), undefined)
  assert.deepEqual(new Set(up.reads), new Set(["updates/run", "health", "sync/harness-readiness"]))
  assert.equal(home.reads.includes("health"), false)
  assert.deepEqual(up.writes, [])
  assert.deepEqual(home.writes, [])
})

test("Update All groups one request per computer and skips major upgrades", async () => {
  const up = computer("up", "Upstairs", [ready(), ready("opencode", "OpenCode")])
  up.catalog[1].updateInfo.latestVersion = "2.0.0"
  up.catalog[1].updateInfo.notes = "Do not display private details"
  const { home, check } = setup([up], [ready("pi", "Pi")])
  home.channel("alpha")
  up.release.channel = "alpha"
  const checked = await check()
  const all = button(checked, "Update All")
  assert.match(all.confirm, /Upstairs/)
  assert.match(all.confirm, /This Mac/)
  assert.doesNotMatch(all.confirm, /OpenCode/)
  assert.match(server(checked).detail, /Alpha/)
  assert.match(checked.groups[1].rows[2].detail, /Major update/)
  assert.match(button(checked.groups[1].rows[2], "Update").confirm, /OpenCode 2 drops support/)
  assert.doesNotMatch(JSON.stringify(checked), /private details|private\/bin/)
  const page = await all.change()
  assert.match(page.note, /3 of 3 updates accepted/)
  assert.deepEqual(
    runs(home).map((r) => r.body),
    [{ harnessIds: ["pi"] }]
  )
  assert.deepEqual(
    runs(up).map((r) => r.body),
    [{ harnessIds: ["claude-code"], serverChannel: "alpha" }]
  )
  assert.equal(home.refreshes, 2)
  assert.equal(page.updating, true)
  assert.equal(button(page, "Update All"), undefined)
})

test("individual harness updates leave the server alone and only cancel a verified pause", async () => {
  const { up, check } = setup()
  const choices = await check()
  const one = button(choices.groups[1].rows[1], "Update")
  const active = await one.change()
  assert.deepEqual(runs(up)[0].body, { harnessIds: ["claude-code"] })
  assert.match(server(active).detail, /Pausing 2 chats/)
  up.drain.harnessIds = ["pi"]
  await assert.rejects(button(server(active), "Stop Update").change())
  assert.equal(runs(up).length, 1)
})

test("a server-only operation can pause, restart and reconnect with a verified new build", async () => {
  const { up, check } = setup([computer("up", "Upstairs", [])])
  up.release.latestVersion = up.health.version
  const checked = await check()
  assert.match(server(checked).value, /Build 7 → 11/)
  const pausing = await update(checked).change()
  assert.deepEqual(runs(up)[0].body, { harnessIds: [], serverChannel: "stable" })
  assert.ok(button(server(pausing), "Stop Update"))
  up.run = run("restarting")
  const restarting = await pausing.observe()
  assert.equal(button(server(restarting), "Stop Update"), undefined)
  assert.match(server(restarting).detail, /restarting/)
  up.offline = true
  const gone = await restarting.observe()
  assert.match(server(gone).detail, /Reconnecting/)
  assert.equal(gone.updating, true)
  up.offline = false
  up.run = run()
  const old = await gone.observe()
  assert.match(server(old).detail, /Waiting for server/)
  up.health.database = "migrating"
  const migrating = await old.observe()
  assert.match(server(migrating).detail, /Updating data/)
  up.health.database = "ready"
  up.updated()
  const done = await migrating.observe()
  assert.match(server(done).detail, /Server updated/)
  assert.equal(done.updating, false)
  assert.equal(update(done), undefined)
  assert.equal(runs(up).length, 1)
})

test("a timed out or failed restart never repeats the update", async () => {
  for (const scenario of ["failed", "timeout"]) {
    const { up, flags, check } = setup()
    const waiting = await update(await check()).change()
    up.run = run()
    if (scenario === "failed") up.health.database = "failed"
    else flags.tick = 301000
    const next = await waiting.observe()
    assert.match(server(next).detail, /could not finish|Couldn’t confirm/)
    assert.equal(next.updating, false)
    assert.equal(runs(up).length, 1)
  }
})

test("stale channel, computer, report, current build or target version stop a confirmed update", async () => {
  for (const change of [
    (f) => f.home.channel("alpha"),
    (f) => (f.up.info.name = "Renamed"),
    (f) => (f.home.info.machineId = "different"),
    (f) => f.up.health.buildNumber++,
    (f) => (f.up.release.latestVersion = "0.47.0"),
    (f) => f.up.release.latestBuildNumber++,
    (f) => (f.up.release.channel = "alpha"),
    (f) => f.up.report.entries[0].timestamp.counter++,
    (f) => (f.up.run = run("continuing")),
    (f) => (f.peers[0] = computer()),
    (f) => f.peers.push(computer("other")),
    (f) => (f.flags.confirmed = false)
  ]) {
    const f = setup()
    const checked = await f.check()
    change(f)
    await assert.rejects(update(checked).change())
    assert.equal(runs(f.up).length, 0)
  }
})

test("a newer harness version or changed upgrade warning blocks the entire batch before any installs", async () => {
  for (const change of [
    (host) => (host.catalog[0].updateInfo.latestVersion = "1.4.0"),
    (host) => (host.catalog[0].updateInfo.notes = "Major update"),
    (host) => (host.catalog[0].name = "Another harness"),
    (host) => (host.catalog = [])
  ]) {
    const { home, up, check } = setup([computer()], [ready()])
    const page = await check()
    change(up)
    await assert.rejects(button(page, "Update All").change())
    assert.equal(runs(home).length, 0)
    assert.equal(runs(up).length, 0)
  }
})

test("a lost receipt stops a multi-computer batch and a second click cannot resubmit it", async () => {
  const machines = [
    computer("first", "First"),
    computer("second", "Second"),
    computer("last", "Last")
  ]
  const { check } = setup(machines)
  const page = await check()
  const second = machines[1]
  const original = second.write.bind(second)
  second.write = async (...args) => {
    await original(...args)
    throw new Error("private network details")
  }
  const all = button(page, "Update All")
  const pending = all.change()
  await assert.rejects(all.change())
  const result = await pending
  assert.match(result.note, /2 of 6 updates accepted/)
  assert.match(result.note, /Second/)
  assert.doesNotMatch(result.note, /private network/)
  assert.deepEqual(
    machines.map((m) => runs(m).length),
    [1, 1, 0]
  )
  await assert.rejects(all.change())
  assert.equal(runs(second).length, 1)
})

test("updating just a subset counts accepted components and never resends a refused one", async () => {
  const { up, check } = setup()
  const page = await check()
  const original = up.write.bind(up)
  up.write = async (...args) => {
    const result = await original(...args)
    result.server = { accepted: false, targetVersion: up.health.version }
    return result
  }
  const result = await button(page, "Update All").change()
  assert.match(result.note, /1 of 2 updates accepted/)
  assert.equal(runs(up).length, 1)
})

test("mismatched receipts are reported as uncertain without leaking source messages", async () => {
  for (const wrong of [
    (r) => (r.server.targetVersion = "0.45.1"),
    (r) => (r.server.targetBuildNumber = 12),
    (r) => (r.run.harnessIds = ["other"]),
    (r) => (r.run = run()),
    (r) => (r.server = undefined)
  ]) {
    const { up, check } = setup()
    const page = await check()
    const original = up.write.bind(up)
    up.write = async (...args) => {
      const result = await original(...args)
      wrong(result)
      return result
    }
    const result = await button(page, "Update All").change()
    assert.match(result.note, /Couldn’t confirm/)
    assert.equal(runs(up).length, 1)
  }
})

test("a broken machine leaves healthy computers usable and no server action without a channel", async () => {
  const offline = computer("down", "Offline")
  offline.offline = true
  const { check, home, up } = setup([computer(), offline])
  home.flags.entries = [{ key: "updateChannel", value: "other" }]
  const checked = await check()
  assert.match(checked.note, /channel is unavailable/)
  assert.equal(update(checked), undefined)
  assert.ok(button(checked.groups[1].rows[1], "Update"))
  assert.equal(
    up.reads.some((p) => p.startsWith("update?")),
    false
  )
  assert.match(server(checked, 2).detail, /connection/)
  assert.equal(offline.writes.length, 0)
})

test("invalid server responses never enable the server action", async () => {
  for (const fields of [
    { currentVersion: "2.0.0" },
    { latestVersion: "bad release" },
    { currentBuildNumber: 2 },
    { latestBuildNumber: -1 },
    { channel: "alpha" },
    { migrationState: "failed" },
    { updateAvailable: "true" },
    { checkedAt: "now" },
    { lastApply: { state: "bad", at: checkedAt } }
  ]) {
    const { up, check } = setup()
    Object.assign(up.release, fields)
    const page = await check()
    assert.equal(update(page), undefined)
    assert.match(page.groups[1].note, /Couldn’t check the server/)
  }
})

test("switching channels while viewing a checked list clears the old release", async () => {
  const { home, check } = setup()
  const page = await check()
  assert.ok(update(page))
  home.channel("alpha")
  const changed = await page.observe()
  assert.equal(update(changed), undefined)
})

test("unverified pause state or unverified progress cannot expose Stop", async () => {
  for (const phase of ["pausing", "restarting", "updating"]) {
    const { up, open } = setup()
    up.run = run(phase, [], { pausing: phase === "pausing" ? 3 : 0 })
    up.drain = { state: "draining", startedAt: checkedAt, remaining: 4 }
    const page = await open()
    assert.equal(button(server(page), "Stop Update"), undefined)
    assert.equal(page.updating, true)
    assert.deepEqual(up.writes, [])
  }
})

test("read-only and unverified installations keep the local panel", async () => {
  for (const change of [
    (m) => (m.write = undefined),
    (m) => (m.info.machineId = ""),
    (m) => (m.info.platform = "linux")
  ]) {
    const home = computer("this-mac")
    change(home)
    const open = machineUpdateCenter(
      home,
      () => {
        throw new Error("Unexpected remote discovery")
      },
      () => true
    )
    const page = await open()
    assert.equal(button(page, "Update All"), undefined)
  }
})

test("large inventories have bounded pages and stable Back navigation", async () => {
  const items = Array.from({ length: 205 }, (_, i) => ready("tool-" + i, "Tool " + i))
  const { open, up } = setup([computer("up", "Upstairs", items)])
  const page = await open()
  const before = up.reads.length
  const next = await button(page, "More").run()
  assert.equal(next.groups[0].title, "Upstairs")
  assert.equal(next.groups[0].rows.at(-1).title, "Tool 204")
  assert.equal(next.back().groups[0].title, "This Mac")
  assert.equal(up.reads.length, before)
  assert.equal(
    page.groups.reduce((n, g) => n + g.rows.length, 0),
    180
  )
})

test("closed pages, name drift and duplicate machine identities cannot authorize new requests", async () => {
  const { check, open, up } = setup()
  const old = await check()
  await open()
  await assert.rejects(update(old).change())
  assert.equal(runs(up).length, 0)
  await assert.rejects(setup([computer("up"), computer("UP")]).open())
  await assert.rejects(setup([computer("up", "Bad\nName")]).open())
})

test("one Update All prompt names the active computer and keeps sentences separated", async () => {
  const { check } = setup()
  const page = await check()
  const row = server(page)
  assert.equal(button(row, "Update Computer"), undefined)
  assert.equal(button(row, "Update All"), undefined)
  const { confirm } = button(page, "Update All")
  assert.match(confirm, /Install these updates\? Upstairs/)
  assert.match(confirm, /1\.3\.0\. Codevisor will pause/)
  assert.doesNotMatch(confirm, /\n/)
})

test("Update Computer is scoped to the selected computer when multiple groups have upgrades", async () => {
  const { check, up, home } = setup([computer()], [ready()])
  const page = await check()
  const choice = button(server(page), "Update Computer")
  assert.match(choice.confirm, /Upstairs/)
  assert.doesNotMatch(choice.confirm, /This Mac/)
  await choice.change()
  assert.equal(runs(up).length, 1)
  assert.equal(runs(home).length, 0)
})

test("a server-only pause requires the same run and a whole-server drain", async () => {
  const { up, check } = setup()
  const page = await update(await check()).change()
  const stop = button(server(page), "Stop Update")
  assert.equal(stop.confirm.includes("Upstairs"), true)
  up.drain.harnessIds = ["claude-code"]
  await assert.rejects(stop.change())
  assert.equal(runs(up).length, 1)
})

test("when a computer disappears during verification, neither old nor replacement can start", async () => {
  const { up, peers, check } = setup()
  const page = await check()
  const replaced = computer()
  const get = up.get.bind(up)
  up.get = async (path) => {
    const result = await get(path)
    if (path === "harnesses?include=lifecycle") peers[0] = replaced
    return result
  }
  await assert.rejects(button(page, "Update All").change(), /Update status changed/)
  assert.equal(runs(up).length, 0)
  assert.equal(runs(replaced).length, 0)
})

test("reopening a pending update follows the installer and explains a new failure", async () => {
  const { up, open, check, flags } = setup()
  await update(await check()).change()
  up.run = run()
  flags.tick = 301000
  up.release.lastApply = { state: "installing", at: checkedAt, message: "Downloading…" }
  const page = await open()
  assert.equal(page.updating, true)
  assert.match(server(page).detail, /Downloading/)
  up.release.lastApply = { state: "failed", at: checkedAt, message: "Disk full" }
  const done = await page.observe()
  assert.match(server(done).detail, /Disk full/)
  assert.equal(done.updating, false)
  assert.equal(runs(up).length, 1)
})
