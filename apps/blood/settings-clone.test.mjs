import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { clonePanel } from "./settings-clone.mjs"
import { action, finish, line, mutations, page, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const url = "/v1/projects/clone-settings"
const desktop = { skip: process.platform === "win32" }

async function folders(t, mode = "interactive", receipt) {
  const current = { baseFolder: "/projects/work", defaultBaseFolder: "/projects/default" }
  const puts = []
  const server = await managedServer(t, {
    routes: {
      "GET /v1/storage": () => ({ status: 404, body: {} }),
      ["PUT " + url](body) {
        puts.push(body)
        const saved = { ...current, baseFolder: body.baseFolder ?? current.defaultBaseFolder }
        if (receipt) return { status: 200, body: receipt(saved) }
        Object.assign(current, saved)
        return { status: 200, body: current }
      }
    }
  })
  server.pages.set(url, current)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  return { current, open: client.open, puts, server }
}

function save(panel, value) {
  const request = action(panel, "Save")
  request.fields[0].value = value
  return request
}

async function editor() {
  const current = { baseFolder: "/projects/work", defaultBaseFolder: "/projects/default" }
  const reads = []
  const puts = []
  const api = {
    home: () => ({ path: "/Users/dev", parent: "/Users", entries: [] }),
    async get(path) {
      reads.push(path)
      if (path === "fs/list") return api.home()
      assert.equal(path, "projects/clone-settings")
      return { ...current }
    },
    async write(method, path, body, status) {
      assert.deepEqual([method, path, status], ["PUT", "projects/clone-settings", 200])
      puts.push(body)
      current.baseFolder = api.persisted
      return { ...current, baseFolder: api.receipt ?? current.baseFolder }
    }
  }
  let panel = await clonePanel(api)
  async function submit(folder) {
    const button = panel.actions.find((entry) => entry.title === "Save")
    panel = await button.change({ folder })
    return panel
  }
  return { api, current, reads, puts, submit }
}

test("Save sends the Swift draft and displays the verified absolute readback", async () => {
  const { api, reads, puts, submit } = await editor()
  api.persisted = "/Users/dev/Work Projects/東京"
  const saved = await submit("~/Work Projects/東京")
  assert.equal(saved.fields[0].value, api.persisted)
  assert.deepEqual(reads, [
    "projects/clone-settings",
    "fs/list",
    "projects/clone-settings",
    "projects/clone-settings"
  ])

  const unchanged = await submit("~/Work Projects/東京")
  assert.match(unchanged.note, /already in use/)
  api.home = () => ({ path: "/Users/new", parent: "/Users", entries: [] })
  api.persisted = "/Users/new"
  assert.equal((await submit("~")).fields[0].value, api.persisted)
  assert.match((await submit("~/")).note, /already in use/)
  assert.deepEqual(puts, [{ baseFolder: "~/Work Projects/東京" }, { baseFolder: "~" }])
})

test("unsupported shell syntax and unsafe suffixes never request a home or write", async () => {
  const { reads, puts, submit } = await editor()
  for (const folder of [
    "~other/src",
    "~+/src",
    "$HOME/src",
    "~/${USER}",
    "~/$(pwd)",
    "~/`pwd`",
    "~/src/*",
    "~/src;pwd",
    "~//src",
    "~/./src",
    "~/../src",
    "~/src/",
    "~/src//repo",
    "~/ src",
    "~/src%2Fother",
    "~/src\\other",
    "~/sk_live_private"
  ]) {
    const rejected = await submit(folder)
    assert.equal(rejected.fields[0].value, folder)
    assert.match(rejected.note, /absolute path/)
  }
  assert.deepEqual(reads, ["projects/clone-settings"])
  assert.deepEqual(puts, [])
})

test("unavailable or unsafe home never falls back to a guessed path", async () => {
  const { api, puts, submit } = await editor()
  for (const path of [undefined, "~", "/", "/Users/../dev", "/Users/dev/"]) {
    api.home = () => ({ path })
    assert.match((await submit("~/src")).note, /verify/)
  }
  api.home = () => {
    throw new Error("Unavailable")
  }
  assert.match((await submit("~/src")).note, /verify/)
  api.persisted = "/absolute"
  assert.equal((await submit("/absolute")).fields[0].value, api.persisted)
  assert.deepEqual(puts, [{ baseFolder: "/absolute" }])
})

test("the path budget includes the expanded home in UTF-8", async () => {
  const { api, puts, submit } = await editor()
  const suffix = "/" + "界".repeat(1361) + "ab"
  api.persisted = "/Users/dev" + suffix
  assert.equal(Buffer.byteLength(api.persisted), 4096)
  assert.match((await submit("~" + suffix + "x")).note, /absolute path/)
  assert.equal((await submit("~" + suffix)).fields[0].value, api.persisted)
  assert.deepEqual(puts, [{ baseFolder: "~" + suffix }])
})

for (const key of ["baseFolder", "defaultBaseFolder"]) {
  test("a change to " + key + " during home lookup cancels the save", async () => {
    const { api, current, puts, submit } = await editor()
    api.home = () => {
      current[key] = "/projects/elsewhere"
      return { path: "/Users/dev", parent: "/Users", entries: [] }
    }
    const refreshed = await submit("~/src")
    assert.match(refreshed.note, /changed elsewhere/)
    assert.equal(refreshed.fields[0].value, current.baseFolder)
    assert.equal(refreshed.groups[0].rows[0].detail, current.defaultBaseFolder)
    assert.deepEqual(puts, [])
  })
}

for (const stage of ["receipt", "persisted"]) {
  test("a different home in the " + stage + " cannot confirm a save", async () => {
    const { api, puts, submit } = await editor()
    api.receipt = "/Users/dev/src"
    api.persisted = "/Users/dev/src"
    api[stage] = "/Users/other/src"
    await assert.rejects(submit("~/src"), /clone location changed/)
    assert.deepEqual(puts, [{ baseFolder: "~/src" }])
  })
}

test(
  "Projects saves a new path once and explicitly resets to the machine default",
  desktop,
  async (t) => {
    const { open, puts, current } = await folders(t)
    const initial = await page(open, start("clone"))
    assert.equal(initial.fields[0].value, current.baseFolder)
    assert.deepEqual(puts, [])
    const folder = "/Users/Work/Client Résumé"
    const request = save(initial, folder)
    assert.ok(request.confirmed)
    assert.equal((await open(line({ ...request, confirmed: false }))).ok, false)
    const saved = await page(open, request)
    assert.equal(saved.fields[0].value, folder)
    assert.equal((await open("@settings-projects")).clone_folder, folder)
    assert.equal((await open(line(request))).ok, false)
    const reset = await page(open, action(saved, "Reset to Default"))
    assert.equal(reset.fields[0].value, current.defaultBaseFolder)
    assert.equal(reset.actions[0].disabled, true)
    assert.deepEqual(puts, [{ baseFolder: folder }, { baseFolder: null }])
  }
)

test(
  "a read-only session can inspect the folder but cannot request the editor",
  desktop,
  async (t) => {
    const { open, current, server } = await folders(t, "read-only")
    assert.equal((await open("@settings-projects")).clone_folder, current.baseFolder)
    assert.equal((await finish(open, start("clone"))).ok, false)
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "invalid paths, unchanged choices and changes made externally never send a PUT",
  desktop,
  async (t) => {
    const { open, current, puts } = await folders(t)
    let panel = await page(open, start("clone"))
    for (const value of [
      "",
      "relative",
      "/tmp/../elsewhere",
      "/tmp//dir",
      "/tmp/",
      current.baseFolder
    ]) {
      panel = await page(open, save(panel, value))
      assert.equal(panel.fields[0].value, value)
      assert.ok(panel.note)
    }
    current.baseFolder = "/projects/elsewhere"
    const refreshed = await page(open, action(panel, "Reset to Default"))
    assert.equal(refreshed.fields[0].value, current.baseFolder)
    assert.match(refreshed.note, /changed elsewhere/)
    assert.deepEqual(puts, [])
  }
)

for (const kind of ["mismatched receipt", "unchanged persisted path"]) {
  test(kind + " leaves the change unconfirmed without retrying", desktop, async (t) => {
    const { open, puts } = await folders(t, "interactive", (saved) =>
      kind === "mismatched receipt" ? { ...saved, baseFolder: "/tmp/wrong" } : saved
    )
    const request = save(await page(open, start("clone")), "/tmp/new")
    assert.equal((await finish(open, request)).reason, "unconfirmed")
    assert.equal((await open(line(request))).ok, false)
    assert.deepEqual(puts, [{ baseFolder: "/tmp/new" }])
  })
}
