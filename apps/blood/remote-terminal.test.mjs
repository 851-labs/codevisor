import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleTerminal } from "./remote-terminal-fixture.mjs"
import { studio } from "./sandbox-fixture.mjs"
import { initial, line, poll, base64 } from "./terminal-live-fixture.mjs"

async function joined(t) {
  const f = await activeOffice(t)
  const term = exampleTerminal(f.data)
  const work = f.room.snapshot().workspaces[0]
  assert.equal(work.new_terminal, true)
  t.after(() => {
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  })
  return { ...f, work, term }
}

async function create(f) {
  const plan = await f.relay("@terminal-plan:" + f.work.id)
  assert.equal(plan.ok, true)
  assert.equal(plan.name, f.data.path)
  const response = await f.relay("@terminal-create:" + plan.ticket)
  assert.equal(response.ok, true)
  assert.equal(response.reason, undefined)
  const tab = response.entries[0]
  assert.equal(tab.id, "terminal:" + plan.ticket)
  assert.equal(tab.terminal_access, true)
  return tab.id
}

async function open(f, tab, visit = 1) {
  const response = await f.relay(line({ ...initial, tab, visit }))
  assert.equal(response.ok, true)
  const { key, data, status } = response.console
  assert.equal(status, "ready")
  assert.match(Buffer.from(data, "base64").toString(), /Lake Studio/)
  return key
}

test(
  "a new workspace terminal opens on its machine and keeps the stream through navigation refresh",
  mac,
  async (t) => {
    const f = await joined(t)
    const tab = await create(f)
    const key = await open(f, tab)
    assert.equal(f.term.writes.length, 3)
    const id = tab.split(":")[1]
    const sessionId = f.id.toUpperCase() + ":" + id.toUpperCase()
    const first = f.term.writes[0]
    assert.equal(first.route, "workspaces/" + f.work.id + "/panes/" + id)
    assert.equal(first.body.resourceId, sessionId)
    const body = { sessionId, cwd: f.data.path, cols: 80, rows: 24 }
    assert.deepEqual(f.term.writes[1], { method: "POST", route: "terminals", body })
    assert.deepEqual(f.term.writes[2].body, { ...body, attachOnly: true })
    const stage = await f.room.prepare(false)
    stage.apply()
    const panes = f.room.snapshot().workspaces[0].tabs
    assert.equal(panes.find((p) => p.id === tab).terminal_access, true)
    f.term.output("runtime-1", "Completed.\r\n")
    await setImmediate()
    const typed = await f.relay(line(poll(key, 2, { tab, input: base64("pwd\r") })))
    assert.equal(typed.ok, true)
    assert.match(Buffer.from(typed.console.data, "base64").toString(), /Completed\./)
    assert.deepEqual(f.term.inputs, [{ runtime: "runtime-1", text: "pwd\r" }])
    assert.equal(f.term.writes.length, 3)
    assert.equal((await f.relay(line(poll(key, 3, { tab, action: "close" })))).ok, true)
    await setImmediate()
    assert.equal(f.term.peers.size, 0)
  }
)

test(
  "two remote terminals keep independent visits and a background poll never steals focus",
  mac,
  async (t) => {
    const f = await joined(t)
    const a = await create(f)
    const ka = await open(f, a)
    const b = await create(f)
    const kb = await open(f, b, 2)
    assert.equal(f.term.peers.size, 2)
    f.term.output("runtime-1", "First shell\r\n")
    f.term.output("runtime-2", "Second shell\r\n")
    await setImmediate()
    const hidden = await f.relay(line(poll(ka, 2, { tab: a, focused: false })))
    assert.match(Buffer.from(hidden.console.data, "base64").toString(), /First shell/)
    const forged = await f.relay(line(poll(ka, 2, { tab: b, visit: 2, input: base64("wrong") })))
    assert.equal(forged.ok, false)
    const second = await f.relay(line(poll(kb, 2, { tab: b, visit: 2, input: base64("ls\r") })))
    assert.match(Buffer.from(second.console.data, "base64").toString(), /Second shell/)
    const resumed = await f.relay(line(poll(ka, 3, { tab: a, input: base64("pwd\r") })))
    assert.equal(resumed.ok, true)
    assert.deepEqual(f.term.inputs, [
      { runtime: "runtime-2", text: "ls\r" },
      { runtime: "runtime-1", text: "pwd\r" }
    ])
    assert.equal(f.term.paths.length, 2)
  }
)

test(
  "a reassigned remote pane is retired on refresh and cannot receive pending keystrokes",
  mac,
  async (t) => {
    const f = await joined(t)
    const tab = await create(f)
    const key = await open(f, tab)
    const pane = f.nav.panes.find((p) => p.id === tab.slice(9))
    pane.createdAt = "2019-03-14T07:00:00.000Z"
    for (let i = 0; i < 2; i++) {
      const refresh = await f.room.prepare(false)
      refresh.apply()
      assert.equal(
        f.room.snapshot().workspaces[0].tabs.some((p) => p.id === tab),
        false
      )
    }
    await setImmediate()
    assert.equal(f.term.peers.size, 0)
    assert.equal((await f.relay(line(poll(key, 2, { tab, input: base64("stale") })))).ok, false)
    assert.equal((await f.relay(line({ ...initial, tab, visit: 2 }))).ok, false)
    assert.deepEqual(f.term.inputs, [])
    assert.equal(f.term.writes.length, 3)
  }
)

test(
  "a pane created elsewhere is discovered, attached without starting and retired on removal",
  mac,
  async (t) => {
    const f = await joined(t)
    const resourceId = "terminal-key"
    const row = {
      id: "elsewhere",
      workspaceId: f.work.id,
      resourceId,
      resourceKind: "terminal",
      paneType: "terminal",
      providerId: "codevisor",
      revision: 1,
      title: "Build",
      position: "zz",
      createdAt: "2026-02-18T02:30:50.000Z"
    }
    f.nav.panes.push(row)
    await f.data.terminals("POST", "terminals", { sessionId: resourceId, cwd: f.data.path })
    const refresh = await f.room.prepare(false)
    assert.equal((await f.relay(line({ ...initial, tab: "terminal:elsewhere" }))).ok, false)
    refresh.apply()
    const key = await open(f, "terminal:elsewhere", 2)
    assert.equal(f.term.writes.at(-1).body.attachOnly, true)
    assert.equal(f.term.writes.at(-1).body.sessionId, resourceId)
    f.nav.panes.pop()
    const remove = await f.room.prepare(false)
    remove.apply()
    assert.equal(
      (
        await f.relay(
          line(poll(key, 2, { tab: "terminal:elsewhere", visit: 2, input: base64("x") }))
        )
      ).ok,
      false
    )
    assert.deepEqual(f.term.inputs, [])
  }
)

test("account changes revoke a focused terminal before the next keystroke", mac, async (t) => {
  const f = await joined(t)
  const tab = await create(f)
  const key = await open(f, tab)
  f.account.userId = "another"
  const reply = await f.relay(line(poll(key, 2, { tab, input: base64("x") })))
  assert.equal(reply.ok, false)
  assert.deepEqual(f.term.inputs, [])
})

test(
  "a remote screen snapshot uses the latest cursor and a one-use line ticket",
  mac,
  async (t) => {
    const f = await joined(t)
    const id = (await create(f)).slice(9)
    const shot = await f.relay("@terminal:" + id)
    assert.match(shot.terminal.text, /Lake Studio/)
    const offer = await f.relay("@terminal-compose:" + id)
    const message =
      "@terminal-input:" + JSON.stringify({ ticket: offer.terminal.input_ticket, text: "pwd" })
    assert.deepEqual(await f.relay(message), { route: "@terminal-input", ok: true, reason: "sent" })
    assert.equal((await f.relay(message)).ok, false)
    assert.deepEqual(f.term.paths, ["/v1/terminals/runtime-1/socket?protocol=2&lastOutputSeq=1"])
    assert.deepEqual(f.term.inputs, [{ runtime: "runtime-1", text: "pwd\r" }])
  }
)

test(
  "a sandbox terminal rejects an ambiguous resource owned by a second workspace",
  mac,
  async (t) => {
    const f = await studio(t)
    const term = exampleTerminal(f.data)
    const { relay, launch } = await f.open()
    const result = await launch()
    const work = result.workspace
    assert.equal(work.new_terminal, true)
    const tab = await create({ ...f, relay, term, work })
    const key = await open({ relay }, tab)
    const original = f.data.nav.panes.find((row) => row.id === tab.slice(9))
    f.data.nav.panes.push({
      ...original,
      id: "other",
      workspaceId: "other-workspace",
      resourceId: original.resourceId.toLowerCase()
    })
    const invalid = await relay(line(poll(key, 2, { tab, input: base64("stale") })))
    assert.equal(invalid.ok, false)
    assert.deepEqual(term.inputs, [])
    assert.deepEqual(f.local, [])
  }
)

test(
  "a sidebar response prepared before creation cannot remove a newer terminal",
  mac,
  async (t) => {
    const f = await joined(t)
    const before = await f.room.prepare(false)
    const tab = await create(f)
    const key = await open(f, tab)
    assert.throws(() => before.apply())
    assert.equal(f.room.snapshot().workspaces[0].tabs.filter((p) => p.id === tab).length, 1)
    const next = await f.room.prepare(false)
    next.apply()
    assert.equal((await f.relay(line(poll(key, 2, { tab, input: base64("ls\r") })))).ok, true)
    assert.equal(f.term.paths.length, 1)
    assert.equal(f.term.writes.length, 3)
  }
)

test(
  "terminal creation rechecks a reviewed checkout and never reuses a declined offer",
  mac,
  async (t) => {
    const f = await joined(t)
    const plan = await f.relay("@terminal-plan:" + f.work.id)
    assert.equal(plan.ok, true)
    const original = f.nav.checkouts[0].createdAt
    f.nav.checkouts[0].createdAt = "2020-09-10T10:23:00.000Z"
    assert.equal((await f.relay("@terminal-create:" + plan.ticket)).ok, false)
    f.nav.checkouts[0].createdAt = original
    assert.equal((await f.relay("@terminal-create:" + plan.ticket)).ok, false)
    assert.deepEqual(f.term.writes, [])
  }
)
