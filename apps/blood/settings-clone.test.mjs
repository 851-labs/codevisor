import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { action, finish, line, mutations, page, start } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const url = "/v1/projects/clone-settings"
const desktop = { skip: process.platform === "win32" }

async function folders(t, mode = "interactive", receipt) {
  const current = { baseFolder: "/projects/work", defaultBaseFolder: "/projects/default" }
  const puts = []
  const server = await managedServer(t, {
    routes: {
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
