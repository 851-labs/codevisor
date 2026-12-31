import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { readProjectSettings, storagePanel } from "./settings-storage.mjs"
import { action, finish, line, mutations, page, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const external = "/Volumes/Studio"
const studio = {
  id: external,
  folder: external + "/codevisor",
  name: "Studio",
  kind: "external",
  freeBytes: 12000000000
}
const copy = { diskId: external, state: "copying", copiedBytes: 50000000, totalBytes: 200000000 }
const setup = start("storage")

function initial() {
  return {
    connected: true,
    diskId: "home",
    disks: [
      {
        id: "home",
        name: "Macintosh HD",
        folder: "/Users/user/.codevisor/worktrees",
        kind: "internal"
      },
      { ...studio }
    ]
  }
}

async function fixture(t, mode = "interactive") {
  const value = initial()
  const writes = []
  const routes = {
    "GET /v1/storage": () => ({ status: 200, body: value }),
    "PUT /v1/storage": (body) => {
      writes.push(body)
      value.move = { ...copy }
      return { status: 200, body: value }
    },
    "DELETE /v1/storage/move": (body) => {
      writes.push(body)
      delete value.move
      return { status: 200, body: value }
    }
  }
  const server = await managedServer(t, { routes })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  return { open: client.open, server, value, writes }
}

const mac = { skip: process.platform !== "darwin" }

test(
  "Projects shows the managed storage disk and read-only clients can see move progress",
  mac,
  async (t) => {
    const { open, server, value } = await fixture(t, "read-only")
    assert.ok(!server.requests.includes("GET /v1/storage"))
    const list = await open("@settings-projects")
    assert.equal(list.clone_folder, "")
    assert.deepEqual(list.storage, {
      name: "Macintosh HD",
      folder: value.disks[0].folder,
      detail: "Internal",
      failure: "",
      moving: false
    })
    assert.ok(!server.requests.includes("GET /v1/projects/clone-settings"))
    value.move = { ...copy }
    const panel = await page(open, setup)
    assert.equal(panel.watch_ms, 2000)
    assert.equal(panel.storage_progress, 250)
    assert.equal(panel.groups[0].rows[0].title, "Studio")
    assert.equal(panel.groups[0].rows[0].detail, "Moving 50 MB of 200 MB")
    assert.ok(panel.groups.every((group) => group.rows.every((row) => !row.actions.length)))
    assert.deepEqual(mutations(server), [])
  }
)

test(
  "only a confirmed move and a separately confirmed cancellation reach the verified machine",
  mac,
  async (t) => {
    const { open, server, writes } = await fixture(t)
    const panel = await page(open, setup)
    const destination = panel.groups[1].rows[1]
    assert.equal(panel.watch_ms, 10000)
    assert.match(destination.value, /12 GB free/)
    assert.match(destination.actions[0].confirm, /open terminals restart/)
    assert.ok(destination.actions[0].confirm.includes(studio.folder))
    const move = action(panel, "Move…")
    assert.equal((await open(line({ ...move, confirmed: false }))).ok, false)
    assert.deepEqual(writes, [])
    const copying = await page(open, move)
    assert.equal(copying.storage_progress, 250)
    assert.equal((await open(line(move))).ok, false)
    const cancel = action(copying, "Cancel Move")
    assert.equal((await open(line({ ...cancel, confirmed: false }))).ok, false)
    const stopped = await page(open, cancel)
    assert.match(stopped.note, /Move cancelled/)
    assert.equal(stopped.storage_progress, undefined)
    assert.equal((await open(line(cancel))).ok, false)
    assert.deepEqual(writes, [{ diskId: external }, undefined])
    assert.deepEqual(mutations(server), ["PUT /v1/storage", "DELETE /v1/storage/move"])
  }
)

test(
  "storage watches reconcile the copy, switching, cleaning and completed disk",
  mac,
  async (t) => {
    const { open, value, writes } = await fixture(t)
    let panel = await page(open, setup)
    value.move = { ...copy, copiedBytes: 0, totalBytes: 0 }
    const watch = async () => {
      const reply = await finish(open, { watch: panel.token })
      assert.equal(reply.ok, true)
      panel = reply.panel
      return panel.groups[0].rows[0]
    }
    assert.match((await watch()).detail, /Getting ready/)
    const cancel = action(panel, "Cancel Move")
    value.move.state = "switching"
    const finishing = await watch()
    assert.match(finishing.detail, /Chats are paused/)
    assert.equal(finishing.actions.length, 0)
    assert.equal((await open(line(cancel))).ok, false)
    value.diskId = external
    value.move.state = "cleaning"
    assert.match((await watch()).detail, /Removing the old copy/)
    delete value.move
    const current = await watch()
    assert.equal(current.title, "Studio")
    assert.equal(current.value, "Current disk")
    assert.equal(panel.watch_ms, 10000)
    assert.deepEqual(writes, [])
  }
)

function model(data = initial()) {
  const writes = []
  const api = {
    get: async (path) => {
      assert.equal(path, "storage")
      return structuredClone(data)
    },
    write: async (...args) => {
      writes.push(args)
      throw new Error("disk not available")
    },
    refresh: () => {}
  }
  return { data, api, writes }
}

for (const [reason, change] of Object.entries({
  "target removed": (s) => s.disks.pop(),
  "current disk disconnected": (s) => {
    s.connected = false
  },
  "another move": (s) => {
    s.move = { ...copy }
  },
  "old folder replaced": (s) => {
    s.disks[0].folder = "/other"
  },
  "destination renamed": (s) => {
    s.disks[1].name = "Drive"
  },
  "destination moved": (s) => {
    s.disks[1].folder = "/other"
  },
  "ownership changed": (s) => {
    s.diskId = external
  }
})) {
  test("storage move rechecks before writing when " + reason, async () => {
    const { api, data, writes } = model()
    const panel = await storagePanel(api)
    change(data)
    const result = await panel.groups[1].rows[1].actions[0].change()
    assert.match(result.note, /Storage changed/)
    assert.deepEqual(writes, [])
  })
}

test("cancellation stops on a replaced or completed copy and when switching begins", async () => {
  for (const changed of [
    { ...copy, diskId: "/Volumes/Other" },
    { ...copy, totalBytes: 220000000 },
    { ...copy, copiedBytes: 1 },
    { ...copy, state: "switching" },
    undefined
  ]) {
    const { data, api, writes } = model()
    data.move = { ...copy }
    const pending = await storagePanel(api)
    data.move = changed
    const result = await pending.groups[0].rows[0].actions[0].change()
    assert.match(result.note, /Storage changed/)
    assert.deepEqual(writes, [])
  }
})

test("uncertain results are read back without a second move", async () => {
  for (const outcome of ["lost", "stale", "failure", "wrong current"]) {
    const { api, data, writes } = model()
    api.write = async (...args) => {
      writes.push(args)
      if (outcome === "lost") throw new Error("private")
      if (outcome === "stale") return { ...data, move: copy }
      if (outcome === "failure") data.failure = "Couldn’t remove the old files."
      return data
    }
    const before = await storagePanel(api)
    const after = await before.groups[1].rows[1].actions[0].change()
    assert.match(after.note, /couldn’t confirm/)
    assert.ok(!after.note.includes("private"))
    assert.deepEqual(writes, [["PUT", "storage", { diskId: external }, 200]])
  }
})

test("a fast move with a verified destination survives a change in free space and disk order", async () => {
  const { data, api } = model()
  api.write = async () => {
    data.diskId = external
    return structuredClone(data)
  }
  const initialPage = await storagePanel(api)
  data.disks.reverse()
  data.disks[0].freeBytes -= 1000
  const result = await initialPage.groups[1].rows[1].actions[0].change()
  assert.match(result.note, /Moved to “Studio”/)
  assert.equal(result.groups[0].rows[0].title, "Studio")
  assert.equal(await result.observe(), undefined)
})

test("missing or disconnected disks remain visible without a move action", async () => {
  const { data, api } = model()
  data.diskId = external
  data.connected = false
  data.failure = "token=not-visible"
  const result = await storagePanel(api)
  assert.ok(!JSON.stringify(result).includes("not-visible"))
  assert.match(result.groups[0].rows[0].detail, /Not connected/)
  assert.ok(result.groups[1].rows.every((disk) => !disk.actions))
})

test("malformed disk lists never replace the project list or fall back to an older write path", async () => {
  const bad = [
    undefined,
    { ...initial(), connected: "yes" },
    { ...initial(), diskId: "unknown" },
    { ...initial(), disks: [...initial().disks, studio] },
    { ...initial(), move: { ...copy, state: "complete" } },
    { ...initial(), move: { ...copy, copiedBytes: -1 } },
    { ...initial(), move: { ...copy, copiedBytes: 500000000 } },
    { ...initial(), disks: [{ ...initial().disks[0], folder: "/Volumes/../oops" }] },
    { ...initial(), disks: [{ ...initial().disks[0], name: "key\nvalue" }] },
    { ...initial(), disks: [{ ...initial().disks[0], name: "secret=private" }] }
  ]
  for (const data of bad) {
    const { api } = model()
    const reads = []
    api.get = async (path) => {
      reads.push(path)
      return data
    }
    await assert.rejects(storagePanel(api))
    const projects = { inspectProjects: async () => [{ id: "project" }] }
    const current = await readProjectSettings("projects", projects, api.get)
    assert.deepEqual(current.project_rows, [{ id: "project" }])
    assert.equal(current.storage, undefined)
    assert.equal(current.clone_folder, "")
    assert.deepEqual(reads, ["storage", "storage"])
  }
})
