import assert from "node:assert/strict"
import { describe, test } from "node:test"

import {
  chat,
  companion,
  design,
  firstLoose,
  lastLoose,
  library,
  notes,
  projectKey,
  projectSidebar,
  shelf,
  tour
} from "./sidebar-project-fixture.mjs"
import { entry, hidden } from "./sidebar-sync-fixture.mjs"

function ranks(rows) {
  const rank = new Map(rows.map((row) => [row.id, row.project_rank ?? 0]))
  return [tour, notes, library, companion, chat].map((id) => rank.get(id))
}

function place(app, workspace, anchor, action = "projectAfter") {
  return app.section(action, { workspace, anchor, key: "list" })
}

const failed = { route: "@section", ok: false }
const original = [1, 3, 4, 4, 0]

describe("arranging the project list in Blood", { skip: process.platform === "win32" }, () => {
  test("a local chat between projects survives reconnect without any server writes", async (t) => {
    const state = await projectSidebar(t)
    const app = await state.launch()
    assert.deepEqual(ranks(app.view.workspaces), original)
    const moved = await place(app, chat, notes)
    assert.ok(moved.ok)
    assert.deepEqual(ranks(moved.layout.rows), [1, 2, 4, 4, 3])
    const later = await state.launch()
    assert.deepEqual(ranks(later.view.workspaces), [1, 2, 4, 4, 3])
    const group = await place(later, library, tour, "projectBefore")
    assert.deepEqual(ranks(group.layout.rows), [2, 3, 1, 1, 4])
    assert.deepEqual(ranks((await state.launch()).view.workspaces), [2, 3, 1, 1, 4])
    assert.deepEqual(state.writes, [])
  })
  test("switching between sync and local layout preserves separate placements", async (t) => {
    const state = await projectSidebar(t)
    const app = await state.launch()
    const sorted = await place(app, notes, library)
    assert.deepEqual(ranks(sorted.layout.rows), [2, 4, 3, 3, 1])
    assert.deepEqual(ranks((await app.section("share")).layout.rows), original)
    assert.deepEqual(ranks((await state.launch()).view.workspaces), original)
    assert.deepEqual(ranks((await app.section("local")).layout.rows), [2, 4, 3, 3, 1])
    assert.deepEqual(state.writes, [])
  })
  test("shared placement preserves invisible machine slots and uploads only the Swift order key", async (t) => {
    const state = await projectSidebar(t)
    const app = await state.launch()
    assert.ok((await app.section("share")).ok)
    const placed = await place(app, chat, notes)
    assert.equal(placed.ok, true)
    assert.deepEqual(ranks(placed.layout.rows), [1, 3, 5, 5, 4])
    assert.equal(state.writes.length, 1)
    const [write] = state.writes
    assert.equal(write.path, "/v1/sync/client-preferences")
    const { entries } = write.body
    assert.equal(entries.length, 1)
    assert.equal(entries[0].key, projectKey)
    assert.deepEqual(entries[0].value, [design, hidden, firstLoose, lastLoose, shelf])
    assert.deepEqual(ranks((await state.launch()).view.workspaces), [1, 3, 5, 5, 4])
    assert.ok(!JSON.stringify(placed.layout).includes("git.example"))
    assert.deepEqual(await place(app, companion, library), failed)
    assert.equal(state.writes.length, 1)
  })
  test("another client changing the order rejects a stale drag, then polling updates it", async (t) => {
    const state = await projectSidebar(t)
    const app = await state.launch()
    assert.ok((await app.section("share")).ok)
    state.preferences.entries[2] = entry(projectKey, [shelf, firstLoose, design], 50)
    assert.deepEqual(await place(app, notes, library), failed)
    assert.deepEqual(state.writes, [])
    const refreshed = await app.poll()
    assert.deepEqual(ranks(refreshed.layout.rows), [3, 2, 1, 1, 0])
    assert.ok((await place(app, chat, library)).ok)
    assert.equal(state.writes.length, 1)
  })
  test("pinned and sectioned items cannot act as the top-level drop anchor", async (t) => {
    const state = await projectSidebar(t)
    state.preferences.entries[0].value = [notes.toUpperCase()]
    const app = await state.launch()
    assert.deepEqual(await place(app, library, notes), failed)
    assert.ok((await app.section("create", { title: "Later", workspace: tour })).ok)
    assert.deepEqual(await place(app, chat, tour), failed)
    assert.deepEqual(await place(app, tour, chat), failed)
    assert.ok((await app.section("share")).ok)
    assert.deepEqual(await place(app, chat, notes), failed)
    assert.deepEqual(await place(app, notes, library), failed)
    assert.deepEqual(state.writes, [])
  })
  test("read-only, hidden grouping, malformed and conflicting requests do not write", async (t) => {
    const state = await projectSidebar(t)
    assert.deepEqual(await place(await state.launch("read-only"), notes, tour), failed)
    const app = await state.launch()
    for (const overrides of [
      { anchor: "" },
      { workspace: "" },
      { workspace: notes, anchor: notes },
      { key: "" },
      { title: "extra" },
      { additional: true },
      { action: "projectTop" }
    ]) {
      assert.deepEqual(
        await app.section("projectAfter", {
          workspace: library,
          anchor: notes,
          key: "list",
          ...overrides
        }),
        failed
      )
    }
    state.preferences.entries[1] = entry("sidebar.grouping", "flat")
    assert.deepEqual(await place(await state.launch(), notes, tour), failed)
    assert.deepEqual(state.writes, [])
  })
  for (const shared of [false, true])
    test(
      "a changed repository identity cannot receive a pending " +
        (shared ? "synced" : "local") +
        " move",
      async (t) => {
        const state = await projectSidebar(t)
        const app = await state.launch()
        if (shared) assert.ok((await app.section("share")).ok)
        state.navigation.projects[0].repoKey = "git.test/new/project"
        assert.deepEqual(await place(app, notes, tour), failed)
        assert.deepEqual(state.writes, [])
      }
    )
  test("an uncertain sync response does not replay the move", async (t) => {
    const state = await projectSidebar(t)
    const app = await state.launch()
    assert.ok((await app.section("share")).ok)
    state.disconnect = true
    assert.deepEqual(await place(app, library, tour, "projectBefore"), failed)
    assert.deepEqual(await place(app, library, tour, "projectBefore"), failed)
    assert.equal(state.writes.length, 1)
    assert.deepEqual(ranks((await state.launch()).view.workspaces), [4, 5, 3, 3, 1])
  })
})
