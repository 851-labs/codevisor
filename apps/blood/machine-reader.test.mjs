import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { composerDrafts } from "./composer-drafts.mjs"
import { mac, choice, fixture, prepared, activeOffice } from "./machine-reader-fixture.mjs"
import { machineReader, peerReply } from "./machine-reader.mjs"
import { remoteCheckouts } from "./remote-checkout.mjs"

test(
  "the reader keeps a remote launch, tab switch, reopen and follow-up on the selected machine",
  mac,
  async (t) => {
    const { snapshot, list, join, next, data, local, pair } = await fixture(t)
    assert.equal(snapshot.machine_targets, true)
    const row = await list()
    assert.equal(row.name, "Upstairs")
    assert.equal(row.first, false)
    assert.equal(row.online, true)
    assert.equal(row.changed, false)
    assert.doesNotMatch(JSON.stringify(row), /upstairs-pc|publicKey|example/)
    const { machine_page: page, project_page: projects } = await join()
    assert.equal(page.name, "Upstairs")
    assert.equal(projects.projects[0].name, "Lake Studio")
    assert.equal((await list()).room, page.key)
    assert.deepEqual(data.log, [])
    const relay = await prepared(next, page.key)
    const fields = {
      ...choice,
      text: "Read the sketch.",
      effort: "high",
      ticket: page.launch,
      retry: false,
      files: []
    }
    const result = await relay("@launch:" + JSON.stringify(fields))
    assert.equal(result.delivery, "accepted")
    assert.equal(result.route, "@launch")
    assert.equal(result.workspace.home.harness, "codex")
    const id = result.workspace.home.id
    assert.equal(id, data.session.id)
    const chat = await relay(id)
    assert.equal(chat.route, id)
    assert.equal(chat.lines[0].text, fields.text)
    assert.equal((await next("local-tab")).ok, true)
    const reopened = await join()
    assert.equal(reopened.machine_page.key, page.key)
    assert.equal(reopened.machine_page.launch, result.next)
    assert.equal(reopened.machine_page.workspaces[0].home.id, id)
    const current = await relay(id)
    const follow = {
      session: id,
      ticket: current.ticket,
      text: "And the draft?",
      files: [],
      retry: false
    }
    assert.equal((await relay("@send:" + JSON.stringify(follow))).delivery, "accepted")
    assert.equal(data.log[2].body.text, follow.text)
    assert.deepEqual(local, ["local-tab"])
    assert.deepEqual(pair.errors, [])
  }
)

test(
  "listing never auto-connects and the identity must still match when choosing",
  mac,
  async (t) => {
    const { next, list, pair, machines, local } = await fixture(t)
    const first = await list()
    const second = await list()
    assert.notEqual(first.key, second.key)
    assert.equal((await next("@join:" + first.key)).ok, false)
    assert.equal((await next("@join:" + second.key)).ok, false)
    const third = await list()
    machines[1].online = false
    assert.equal((await next("@join:" + third.key)).ok, false)
    const offline = await list()
    assert.equal(offline.online, false)
    machines[1].online = true
    assert.equal((await next("@join:" + offline.key)).ok, false)
    assert.deepEqual(pair.requests, [])
    assert.deepEqual(local, [])
  }
)

test(
  "changed keys remain blocked, including across a second list and an earlier join choice",
  mac,
  async (t) => {
    const { next, list, account, pair } = await fixture(t)
    const before = await list()
    account.machines[1].publicKey = Buffer.alloc(32, 13).toString("base64url")
    assert.equal((await next("@join:" + before.key)).ok, false)
    const current = await list()
    assert.equal(current.changed, true)
    assert.equal((await next("@join:" + current.key)).ok, false)
    assert.deepEqual(pair.requests, [])
  }
)

test(
  "a first connection is disclosed and acceptance is scoped to the local server and account",
  mac,
  async (t) => {
    const saved = new Map()
    const f = await fixture(t, {
      storage: (name) => () => {
        const profile = structuredClone(saved.get(name) ?? {})
        return { profile, save: () => saved.set(name, structuredClone(profile)) }
      }
    })
    assert.equal((await f.list()).first, true)
    assert.equal(saved.size, 0)
    const room = await f.join()
    assert.equal((await f.list()).first, false)
    assert.equal((await f.list()).room, room.machine_page.key)
    assert.equal(saved.size, 1)
    f.account.userId = "someone-else"
    assert.equal((await f.list()).first, true)
    assert.equal((await f.next("@peer:" + room.machine_page.key + ":missing")).ok, false)
    assert.deepEqual(f.data.log, [])
  }
)

test("a stale local device cannot pin or join a machine", mac, async (t) => {
  const { next, list, pair } = await fixture(t, {
    storage: () => () => ({
      profile: {},
      save() {
        assert.fail("Unexpected pin")
      }
    }),
    checkMachine: () => ({ id: "this-mac", machineId: "replaced", cloudDeviceId: "device-home" })
  })
  const before = await list()
  assert.equal((await next("@join:" + before.key)).ok, false)
  assert.deepEqual(pair.requests, [])
})

test(
  "unknown, nested and local-only routes cannot escape a room or stop the reader",
  mac,
  async (t) => {
    const { next, join, data, local } = await fixture(t)
    const {
      machine_page: { key }
    } = await join()
    const missing = "00000000-0000-4000-8000-000000000001"
    for (const route of [
      "@peer:" + key + ":@machines",
      "@settings-panel:{}",
      "@terminal-live:{}",
      "@join:" + key,
      "@add-project:{}",
      "@bot-form:{}",
      "@preferences:{}"
    ]) {
      const result = await next("@peer:" + key + ":" + route)
      assert.deepEqual(result, { route: "@peer", ok: false })
    }
    assert.deepEqual(await next("@peer:" + missing + ":@send:{}"), { route: "@send", ok: false })
    assert.equal((await next("@peer:" + key + ":@launch:{}")).ok, false)
    assert.deepEqual(local, [])
    assert.deepEqual(data.log, [])
    assert.equal((await next("local-tab")).ok, true)
    assert.deepEqual(local, ["local-tab"])
  }
)

test(
  "read-only, unsigned and offline readers keep the machine picker unavailable",
  mac,
  async (t) => {
    const { api } = await fixture(t)
    for (const props of [
      { mode: "read-only" },
      { cloud: undefined },
      { storage: undefined },
      { live: false },
      { connect: undefined },
      { info: {} }
    ]) {
      const snapshot = { workspaces: [] }
      assert.equal(machineReader({ ...api, ...props }, snapshot), undefined)
      assert.equal(snapshot.machine_targets, undefined)
    }
  }
)

test(
  "remote chat drafts survive a new room within the same account and never reach the remote server",
  mac,
  async (t) => {
    const { join, next, api, pair, data } = await fixture(t)
    const { machine_page: page } = await join()
    const relay = await prepared(next, page.key)
    const fields = {
      ...choice,
      text: "Read the sketch.",
      effort: "high",
      ticket: page.launch,
      retry: false,
      files: []
    }
    const { workspace } = await relay("@launch:" + JSON.stringify(fields))
    const chat = workspace.home.id
    const draft = (key = "", text = "") =>
      "@draft:" + JSON.stringify({ chat, scope: "", key, text })
    assert.equal((await relay(draft())).ok, false)
    const loaded = await relay(chat)
    assert.equal(loaded.ok, true)
    const first = await relay(draft())
    assert.equal(first.ok, true)
    assert.equal(first.draft_text, "")
    const text = "Finish this tomorrow 🌱"
    const before = pair.requests.length
    const saved = await relay(draft(first.key, text))
    assert.deepEqual(saved, { route: "@draft", ok: true, key: first.key })
    assert.equal(pair.requests.length, before)
    assert.equal((await relay(draft("wrong-key", "replace"))).ok, false)
    const other = machineReader(api, { workspaces: [] })
    const listing = await other.open("@machines")
    const second = await other.open("@join:" + listing.machine_choices[0].key)
    assert.equal(second.ok, true)
    const live = other.resolve(second.machine_page.key)
    assert.equal((await live.callbacks.draft(draft())).ok, false)
    const reopened = await live.open(chat)
    assert.equal(reopened.ok, true)
    assert.ok(!JSON.stringify(reopened).includes(text))
    const restored = await live.callbacks.draft(draft())
    assert.notEqual(restored.key, first.key)
    assert.equal(restored.draft_text, text)
    assert.equal(data.log.length, 2)
    assert.ok(!JSON.stringify(pair.requests).includes(text))
    assert.deepEqual(pair.errors, [])
  }
)

test(
  "draft keys are scoped to the joined account, public key, device, database and exact session",
  mac,
  async (t) => {
    const { target, context } = await fixture(t)
    const route = {
      serverId: target.serverId,
      id: "child",
      workspaceId: "group",
      createdAt: "today",
      workspaceCreated: "then"
    }
    function drafts(params = {}, server = {}) {
      const device = { ...target, ...params }
      const info = {
        id: device.serverId,
        kind: "remote",
        machineId: "test-db",
        cloudDeviceId: device.deviceId,
        ...server
      }
      const owner = remoteCheckouts(info, device)
      return composerDrafts(context.storage, owner.info)
    }
    const session = drafts()
    const { key } = session.load(route)
    assert.ok(session.change({ key, text: "session draft" }))
    assert.equal(drafts().load(route).text, "session draft")
    for (const other of [
      drafts({ pin: "other-user" }),
      drafts({ deviceId: "replacement" }),
      drafts({ fingerprint: "replacement" }),
      drafts({}, { machineId: "new-database" })
    ])
      assert.equal(other.load(route).text, "")
    assert.equal(drafts().load({ ...route, createdAt: "tomorrow" }).text, "")
    assert.equal(drafts().load("new"), undefined)
    assert.equal(
      composerDrafts(context.storage, {
        id: target.serverId,
        machineId: "test-db",
        kind: "remote"
      }).load(route),
      undefined
    )
  }
)

test(
  "rejoining updates titles and project choices without replacing a pending delivery route",
  mac,
  async (t) => {
    const { join, room, id, nav, original, relay } = await activeOffice(t)
    const chat = await relay(id)
    nav.workspaces[0].name = "Drawing board"
    nav.sessions[0].title = "Today’s drawings"
    nav.projects[0].name = "New studio"
    nav.eventCursor++
    const reply = await join()
    const row = reply.machine_page.workspaces[0]
    assert.equal(row.name, "Drawing board")
    assert.equal(row.home.title, "Today’s drawings")
    assert.equal(reply.project_page.projects[0].name, "New studio")
    assert.equal(room.routes.get(id), original)
    const follow = {
      session: id,
      ticket: chat.ticket,
      text: "One more drawing.",
      files: [],
      retry: false
    }
    assert.equal((await relay("@send:" + JSON.stringify(follow))).delivery, "accepted")
  }
)

test(
  "the remote sidebar surfaces external tab arrivals even if the local cursor did not change",
  mac,
  async (t) => {
    const { fleet, room, key, nav, id, original } = await activeOffice(t)
    const other = "another-drawing"
    nav.sessions.push({ ...nav.sessions[0], id: other, title: "A second opinion" })
    nav.panes.push({ ...nav.panes[0], id: "other-pane", resourceId: other })
    nav.eventCursor++
    const local = { route: "@sidebar", ok: true, through: 71, unchanged: true }
    assert.equal(fleet.sidebar(local), local)
    const deadline = AbortSignal.timeout(9000)
    let update
    do {
      await setImmediate(undefined, { signal: deadline })
      update = fleet.sidebar(local)
    } while (!update.machine_page)
    assert.equal(update.unchanged, true)
    assert.equal(update.machine_page.key, key)
    assert.equal(update.machine_page.workspaces[0].tabs[0].id, other)
    assert.equal(room.routes.get(id), original)
    assert.equal(room.routes.get(other).workspaceId, original.workspaceId)
    assert.equal(fleet.sidebar(local), local)
  }
)

test(
  "remote withdrawals retire reads and restore the exact chat only after revalidation",
  mac,
  async (t) => {
    const { join, nav, id, room, original } = await activeOffice(t)
    nav.workspaces[0].isArchived = true
    nav.eventCursor++
    assert.deepEqual((await join()).machine_page.workspaces, [])
    assert.equal(room.routes.has(id), false)
    await assert.rejects(room.open(id))
    nav.workspaces[0].isArchived = false
    nav.eventCursor++
    await join()
    assert.equal(room.routes.get(id), original)
    nav.sessions[0].createdAt = "2026-06-12T08:00:00Z"
    nav.eventCursor++
    await assert.rejects(room.prepare(true))
    await assert.rejects(room.open(id))
  }
)

test(
  "late, partial, duplicate and regressed navigation cannot replace a verified roster",
  mac,
  async (t) => {
    const { nav, room, original, id } = await activeOffice(t)
    const older = await room.prepare(false)
    nav.eventCursor++
    nav.workspaces[0].name = "Later"
    const newer = await room.prepare(true)
    newer.apply()
    assert.throws(older.apply)
    nav.eventCursor -= 2
    await assert.rejects(room.prepare(false))
    nav.eventCursor += 3
    nav.sessions.push({ ...nav.sessions[0] })
    await assert.rejects(room.prepare(false))
    delete nav.sessions
    await assert.rejects(room.prepare(false))
    assert.equal(room.routes.get(id), original)
    assert.equal(room.snapshot().workspaces[0].name, "Later")
  }
)

test("a dropped peer preserves JSON and image framing without exposing connection errors", async () => {
  const key = "e7ddfe6e-0c96-4808-bc0d-3e6861a477bc"
  const resolve = (value) => (value === key ? {} : undefined)
  let failures = 0
  const fail = async () => {
    failures++
    throw new Error("internal connection details")
  }
  const read = (route) => peerReply("@peer:" + key + ":" + route, resolve, fail)
  for (const [request, route] of [
    ["@relative:{}", "@relative"],
    ["@rename:{}", "@rename"],
    ["conversation", "conversation"],
    ["media:folder", "media:folder"]
  ]) {
    assert.deepEqual(await read(request), [JSON.stringify({ route, ok: false }) + "\n"])
  }
  assert.deepEqual(await read("@workspace-picture:lost"), [Buffer.alloc(4)])
  assert.equal(failures, 5)
  assert.deepEqual(
    await peerReply("@peer:" + key + ":conversation", resolve, async () => ["loaded\n"]),
    ["loaded\n"]
  )
})
