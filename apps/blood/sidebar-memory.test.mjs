import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test, describe } from "node:test"

import { botSetup } from "./bot-home-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { localSession } from "./mac/session.mjs"
import { sidebarMemory } from "./sidebar-memory.mjs"
import { workspaceRegistry } from "./workspace-registry.mjs"

const empty = { bots: false, workspace: "", tab: "", archived: false, bot: "" }
const first = { ...empty, workspace: "Garden", tab: "home" }
const side = { ...first, tab: "side" }
const bot = { ...empty, bots: true, bot: "Fern" }
const historic = { ...empty, archived: true, workspace: "Spring", tab: "archive:main" }
const ok = { route: "@selection", ok: true }
const rejected = { ...ok, ok: false }
const message = (choice) => "@selection:" + JSON.stringify(choice)
function fixture() {
  const profile = {}
  const stores = []
  function storage(name) {
    assert.equal(name, "sidebar-selection")
    return () => {
      const copy = structuredClone(profile)
      return {
        profile: copy,
        save() {
          Object.assign(profile, copy)
          stores.push(structuredClone(profile))
        }
      }
    }
  }
  const info = { id: "mac", machineId: "owner", kind: "local" }
  const rows = [
    {
      id: "Garden",
      home: { id: "home" },
      tabs: [{ id: "side" }, { id: "file:notes", kind: "file" }]
    },
    {
      id: "Spring",
      archived: true,
      home: { id: "archive:main", kind: "chat" },
      tabs: [{ id: "archive:child", kind: "chat" }]
    }
  ]
  const base = {
    serverId: info.id,
    workspaceId: "Garden",
    projectId: "flowers",
    workspaceCreated: "winter",
    createdAt: "dawn"
  }
  const routes = new Map([
    ["home", { ...base, pane: "main", id: "home" }],
    ["side", { ...base, pane: "other", id: "side" }],
    [
      "file:notes",
      {
        ...base,
        pane: "notes",
        id: "file:notes",
        path: "/work/Secret.md",
        root: "/work",
        checkout: "c",
        checkoutCreated: "spring"
      }
    ]
  ])
  const retired = new Map(
    ["archive:main", "archive:child"].map((id) => [
      id,
      { workspaceId: "Spring", id, key: "identity_" + id }
    ])
  )
  const fern = {
    id: "Fern",
    server: "mac",
    machine: "owner",
    state: "active",
    botCreated: "winter",
    sessionCreated: "spring",
    workspaceCreated: "spring",
    projectCreated: "spring",
    project: "garden-project",
    workspace: "fern-home",
    session: "fern-session"
  }
  const bots = { owner: (id) => (id === "Fern" ? fern : undefined) }
  const open = (mode = "interactive", current = rows) =>
    sidebarMemory({ storage, mode, info, routes, bots }, current, retired)
  return { open, stores, profile, rows, info, fern, routes, retired }
}

test("the sidebar remembers Code and Bots independently without writing during startup", () => {
  const { open, stores, profile } = fixture()
  const current = open()
  assert.deepEqual(current.initial, empty)
  assert.deepEqual(stores, [])
  assert.deepEqual(current.change(message(side)), ok)
  assert.deepEqual(current.change(message(bot)), ok)
  const fresh = open()
  assert.deepEqual(fresh.initial, { ...side, bots: true })
  const listing = { ok: true, route: "@bots", bots: [{ id: "Seed" }, { id: "Fern" }] }
  fresh.offer(listing)
  assert.equal(listing.selected_bot, "Fern")
  assert.equal(stores.length, 2)
  assert.doesNotMatch(JSON.stringify(profile), /Fern|Garden|Secret|flowers|spring|side|dawn/)
  assert.deepEqual(fresh.change(message(empty)), ok)
  assert.deepEqual(open().initial, empty)
  delete listing.selected_bot
  open().offer(listing)
  assert.equal(listing.selected_bot, "Fern")
})

test("the profile separates both connection modes and every server and machine", () => {
  const { open, info } = fixture()
  assert.equal(open().change(message(side)).ok, true)
  assert.deepEqual(open("read-only").initial, empty)
  assert.equal(open("read-only").change(message(first)).ok, true)
  assert.deepEqual(open().initial, side)
  info.id = "replacement"
  assert.deepEqual(open().initial, empty)
  info.id = "mac"
  info.machineId = "foreign"
  assert.deepEqual(open("read-only").initial, empty)
  assert.equal(open("offline"), undefined)
  info.kind = "remote"
  assert.equal(open(), undefined)
})

test("new workspaces and new chats become eligible only after registration", () => {
  const { open, rows, routes, info } = fixture()
  const registry = workspaceRegistry({
    info,
    view: { workspaces: [rows[0]] },
    routes,
    inspector: { register() {} },
    archived: [rows[1]]
  })
  const current = () => open("interactive", registry.destinations)
  const session = current()
  const newChat = { ...first, workspace: "North", tab: "main" }
  const note = { ...newChat, tab: "beds" }
  const original = routes.get("home")
  routes.set("main", { ...original, workspaceId: newChat.workspace, id: "main" })
  routes.set("beds", { ...original, workspaceId: newChat.workspace, id: "beds", pane: "other" })
  assert.deepEqual(session.change(message(newChat)), rejected)
  registry.add({ id: "North", home: { id: "main" }, tabs: [] }, {})
  assert.deepEqual(session.change(message(newChat)), ok)
  assert.deepEqual(current().initial, newChat)
  assert.deepEqual(session.change(message(note)), rejected)
  registry.addTabs("North", [{ id: "beds" }])
  assert.deepEqual(session.change(message(note)), ok)
  assert.deepEqual(current().initial, note)
  registry.remove("North")
  assert.deepEqual(current().initial, empty)
  assert.deepEqual(session.change(message(note)), rejected)
  assert.equal(rows[0].tabs.length, 2)
})

test("archiving and restoring update destinations without mixing their keys", () => {
  const { open, rows, routes, retired, info } = fixture()
  const registry = workspaceRegistry({
    info,
    view: { workspaces: [rows[0]] },
    routes,
    inspector: { register() {} }
  })
  const current = () => open("interactive", registry.destinations)
  const client = current()
  assert.deepEqual(client.change(message(first)), ok)
  const tab = { id: "archive:previous", kind: "chat" }
  const older = { ...first, tab: tab.id, archived: true }
  retired.set(tab.id, { id: tab.id, workspaceId: first.workspace, key: "older" })
  registry.remove(first.workspace, { id: first.workspace, home: tab, tabs: [], archived: true })
  assert.deepEqual(current().initial, empty)
  assert.deepEqual(client.change(message(first)), rejected)
  assert.deepEqual(client.change(message(older)), ok)
  assert.deepEqual(current().initial, older)
  registry.add(rows[0], {})
  assert.deepEqual(current().initial, empty)
  assert.deepEqual(client.change(message(older)), rejected)
  assert.deepEqual(client.change(message(side)), ok)
  assert.deepEqual(current().initial, side)
})

test("a document selection never stores its actual filename, path or checkout", () => {
  const { open, profile, routes } = fixture()
  const note = { ...first, tab: "file:notes" }
  assert.equal(open().change(message(note)).ok, true)
  assert.deepEqual(open().initial, note)
  assert.doesNotMatch(JSON.stringify(profile), /file:|notes|\/work|Secret|checkout|spring/)
  routes.get("file:notes").path = "/work/Other.md"
  assert.deepEqual(open().initial, first)
})

test("a replaced tab falls back to its parent and opens again only after explicit selection", () => {
  const { open, routes } = fixture()
  assert.deepEqual(open().change(message(side)), ok)
  routes.get("side").createdAt = "later"
  assert.deepEqual(open().initial, first)
  assert.deepEqual(open().change(message(side)), ok)
  assert.deepEqual(open().initial, side)
})

test("a missing or moved tab or case collision falls back to its parent", () => {
  for (const change of [
    (f) => f.routes.delete("side"),
    (f) => {
      f.routes.get("side").workspaceId = "Other"
    },
    (f) => f.rows[0].tabs.push({ id: "SIDE" })
  ]) {
    const f = fixture()
    f.open().change(message(side))
    change(f)
    assert.deepEqual(f.open().initial, first)
    assert.deepEqual(f.open().change(message(side)), rejected)
  }
})

test("a duplicate, replaced or archived parent cannot take the place of an active selection", () => {
  for (const change of [
    (f) => f.rows.push({ ...f.rows[0], id: "garden" }),
    (f) => {
      for (const route of f.routes.values()) route.workspaceCreated = "later"
    },
    (f) => {
      f.rows[0].archived = true
    },
    (f) => {
      f.rows[0].tabs.push({ id: "HOME" })
    },
    (f) => {
      f.rows.shift()
    }
  ]) {
    const f = fixture()
    f.open().change(message(side))
    change(f)
    assert.deepEqual(f.open().initial, empty)
  }
})

test("archive selection requires the corresponding archived workspace and pane", () => {
  const { open, retired } = fixture()
  const place = { ...historic, tab: "archive:child" }
  assert.deepEqual(open().change(message({ ...place, archived: false })), rejected)
  assert.deepEqual(open().change(message(place)), ok)
  assert.deepEqual(open().initial, place)
  retired.delete(place.tab)
  assert.deepEqual(open().initial, historic)
  retired.get(historic.tab).key = "another"
  assert.deepEqual(open().initial, empty)
})

test("ephemeral, unsupported, image, browser and terminal panes cannot be automatic destinations", () => {
  const { open, rows } = fixture()
  for (const flags of [
    { temporary: true },
    { preview: true },
    { unsupported: true },
    { raster: true },
    { kind: "browser" },
    { kind: "terminal" },
    { kind: "new-tab" }
  ]) {
    rows[0].tabs[0] = { id: "side", ...flags }
    assert.deepEqual(open().change(message(side)), rejected)
  }
})

test("an inactive, duplicated or replaced bot does not receive the restored selection", () => {
  for (const change of [
    (f, listing) => listing.bots.push({ id: "fern" }),
    (f, listing) => {
      listing.bots[0].archived = true
    },
    (f) => {
      f.fern.state = "archived"
    },
    (f) => {
      f.fern.botCreated = "later"
    },
    (f) => {
      f.fern.session = "foreign"
    },
    (f) => {
      f.fern.workspaceCreated = "later"
    },
    (f) => {
      f.fern.machine = "different"
    }
  ]) {
    const f = fixture()
    f.open().change(message(bot))
    const listing = { ok: true, route: "@bots", bots: [{ id: "Fern" }] }
    change(f, listing)
    f.open().offer(listing)
    assert.equal(listing.selected_bot, undefined)
  }
})

test("malformed, cross-mode, or unverified selections cannot replace history", () => {
  const { open, stores } = fixture()
  const client = open()
  const bad = [
    {},
    { ...first, extra: true },
    { ...bot, workspace: "Garden" },
    { ...first, bot: "Fern" },
    { ...empty, archived: true },
    { ...empty, tab: "side" },
    { ...bot, bot: "Missing" },
    { ...first, tab: "file:../../bad" },
    { ...first, bots: 1 }
  ]
  for (const line of ["@selection:{", "@draft:" + JSON.stringify(side), ...bad.map(message)])
    assert.deepEqual(client.change(line), rejected)
  assert.deepEqual(stores, [])
})

describe("installed Mac sidebar", { skip: process.platform === "win32" }, () => {
  const art = {
    aliases: { fileNames: {}, fileExtensions: {} },
    icons: {},
    harnesses: [],
    artwork: []
  }
  async function managed(t) {
    const fern = botSetup()
    const server = await managedServer(t, { routes: fern.routes })
    fern.register(server.pages)
    const file = join(
      server.home,
      "Library",
      "Application Support",
      "Codevisor Blood",
      "sidebar-selection.json"
    )
    async function open(mode = "interactive") {
      const app = await localSession(server.home, mode, art)
      t.after(() => app.callbacks.close())
      const { navigation } = JSON.parse(app.input)
      return { selected: navigation.selected_place, main: navigation.workspaces[0], app }
    }
    return { ...server, open, file }
  }
  test("the real reader remembers verified conversations and has no server writes or new startup reads", async (t) => {
    const { open, file, requests } = await managed(t)
    const { app, main, selected } = await open()
    assert.deepEqual(selected, empty)
    assert.equal(existsSync(file), false)
    const place = { ...empty, workspace: main.id, tab: main.home.id }
    assert.equal((await app.open(main.home.id)).ok, true)
    assert.deepEqual(app.callbacks.selection(message(place)), ok)
    assert.deepEqual((await open()).selected, place)
    assert.deepEqual((await open("read-only")).selected, empty)
    assert.equal((await app.open("@bots")).ok, true)
    assert.deepEqual(app.callbacks.selection(message({ ...bot, bot: "fern" })), ok)
    const base = requests.length
    const fresh = await open()
    assert.deepEqual(fresh.selected, { ...place, bots: true })
    assert.ok(requests.slice(base).every((x) => !x.includes("/sessions/") && !x.includes("/bots")))
    assert.equal((await fresh.app.open("@bots")).selected_bot, "fern")
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const record = Object.values(JSON.parse(readFileSync(file, "utf8")))[0]
    for (const token of [record.workspace, record.tab, record.bot]) {
      assert.match(token, /^[a-f0-9]{64}$/)
      assert.notEqual(token, main.id)
    }
    assert.ok(requests.every((x) => x.startsWith("GET ")))
  })
  test("invalid history cannot prevent a connection or be overwritten", async (t) => {
    const { open, file } = await managed(t)
    const { app } = await open()
    app.callbacks.selection(message(empty))
    writeFileSync(file, "broken")
    assert.deepEqual(app.callbacks.selection(message(empty)), rejected)
    const fresh = await open()
    assert.equal(fresh.selected, undefined)
    assert.equal(fresh.app.callbacks.selection, undefined)
    assert.equal(readFileSync(file, "utf8"), "broken")
  })
})
