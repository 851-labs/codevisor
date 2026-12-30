import assert from "node:assert/strict"
import { describe, test } from "node:test"

import { entry, hidden, later, projects, sidebarServer } from "./sidebar-sync-fixture.mjs"

const [first, second, third] = projects
const pins = "/v1/sync/client-preferences"
const groups = "/v1/sync/workspace-sections"
const sectionFailed = { route: "@section", ok: false }
const pinFailed = { route: "@pin", ok: false }

describe("installed sidebar sharing", { skip: process.platform === "win32" }, () => {
  test("sharing pulls the current layout without uploading private sections or losing local choices", async (t) => {
    const { launch, writes, server } = await sidebarServer(t)
    const app = await launch()
    assert.ok(app.view.sync_sidebar)
    assert.equal((await app.pin(third, false)).ok, true)
    const created = await app.section("create", { title: "On this Mac", workspace: first })
    assert.equal(created.ok, true)
    const shared = await app.section("share")
    assert.equal(shared.enabled, true)
    assert.match(shared.layout.revision, /^shared-/)
    assert.deepEqual(shared.layout.sections, [{ key: later, title: "Up next" }])
    assert.deepEqual(shared.pinned, [first, third])
    const reopened = await launch()
    assert.match(reopened.view.section_revision, /^shared-/)
    assert.notEqual(reopened.view.section_revision, shared.layout.revision)
    assert.deepEqual(
      await reopened.section("local", { revision: shared.layout.revision }),
      sectionFailed
    )
    assert.deepEqual(reopened.view.pinned, [first, third])
    const local = await reopened.section("local")
    assert.equal(local.enabled, false)
    assert.deepEqual(local.pinned, [first])
    assert.equal(local.layout.rows.find((row) => row.id === first).section, created.key)
    assert.equal((await launch()).view.section_revision, local.layout.revision)
    assert.deepEqual(await app.pin(first, false), pinFailed)
    assert.deepEqual(writes, [])
    assert.ok(server.requests.every((line) => line.startsWith("GET ")))
  })

  test("pin edits preserve other machines and never rewrite other preference fields", async (t) => {
    const { launch, writes, preferences } = await sidebarServer(t)
    const app = await launch()
    assert.ok((await app.section("share")).ok)
    assert.deepEqual((await app.pin(second, true)).pinned, [first, second, third])
    const receipt = await app.pin(third, true, { key: "pinned", action: "before", anchor: second })
    assert.deepEqual(receipt.pinned, [first, third, second])
    assert.deepEqual((await app.pin(second, false)).pinned, [first, third])
    assert.equal(writes.length, 3)
    assert.deepEqual(
      writes.map(({ path }) => path),
      [pins, "/v1/workspaces/" + third, pins]
    )
    assert.equal(writes[1].body.sidebarOrder.expectedRevision, 3)
    assert.equal(receipt.layout.rows[1].id, first)
    assert.ok(receipt.layout.revision.startsWith("shared-"))
    for (const { path, body } of [writes[0], writes[2]]) {
      assert.equal(path, pins)
      assert.deepEqual(
        body.entries.map((e) => e.key),
        ["sidebar.pinnedWorkspaces"]
      )
      assert.ok(body.entries[0].value.includes(hidden))
    }
    assert.deepEqual(
      preferences.entries.find((e) => e.key === "sidebar.grouping"),
      entry("sidebar.grouping", "project")
    )
    const next = await launch()
    assert.deepEqual(next.view.pinned, [first, third])
    assert.equal(next.view.workspaces.find((row) => row.id === second).section, later)
  })

  test("create, rename, move, assign and delete produce Swift sections with fresh clocks", async (t) => {
    const { launch, writes, sections } = await sidebarServer(t)
    const app = await launch()
    await app.section("share")
    const created = await app.section("create", { title: "Review", workspace: first })
    assert.equal(created.ok, true)
    const { key } = created
    assert.match(key, /^section:[0-9a-f-]{36}$/)
    assert.equal(created.layout.rows.find((row) => row.id === first).section, key)
    const title = await app.section("rename", { key, title: "Inbox" })
    assert.equal(title.layout.sections.at(-1).title, "Inbox")
    assert.equal((await app.section("up", { key })).layout.sections[0].key, key)
    assert.ok((await app.section("assign", { key, workspace: second })).ok)
    const deleted = await app.section("delete", { key })
    assert.ok(deleted.layout.rows.every((row) => row.section === "list"))
    assert.equal(writes.length, 5)
    assert.ok(writes.every((w) => w.path === groups))
    assert.equal(writes.at(-1).body.entries.length, 3)
    assert.ok(writes.at(-1).body.entries.every((e) => e.deleted && e.value === null))
    assert.equal(sections.entries.filter((e) => !e.deleted).length, 1)
  })
})

async function sharedFixture(t) {
  const state = await sidebarServer(t)
  const app = await state.launch()
  const start = await app.section("share")
  assert.equal(start.enabled, true)
  return { state, app, start }
}

describe("shared sidebar edits via the real reader", { skip: process.platform === "win32" }, () => {
  test("moving from Pinned to an anchored section reorders the workspace, changes membership, then unpins", async (t) => {
    const { app, state, start } = await sharedFixture(t)
    const reply = await app.pin(first, false, { key: later, action: "after", anchor: second })
    assert.ok(reply.ok)
    assert.deepEqual(reply.pinned, [third])
    assert.notEqual(reply.layout.revision, start.layout.revision)
    assert.deepEqual(
      reply.layout.rows.map((row) => row.id),
      [second, first, third]
    )
    assert.deepEqual(
      state.writes.map((w) => w.path),
      ["/v1/workspaces/" + first, groups, pins]
    )
    assert.deepEqual(Object.keys(state.writes[0].body), ["sidebarOrder"])
    assert.equal(state.writes[0].body.sidebarOrder.expectedRevision, 3)
    assert.equal(
      state.writes[0].body.sidebarOrder.position,
      state.navigation.workspaces[0].sidebarPosition
    )
    assert.deepEqual(
      state.writes[1].body.entries.map((item) => item.key),
      ["member:" + first]
    )
    assert.deepEqual(state.writes[2].body.entries[0].value, [third.toUpperCase(), hidden])
    assert.deepEqual(
      (await state.launch()).view.workspaces.map((item) => item.id),
      [second, first, third]
    )
  })

  test("regular section order changes reach the workspace PATCH only", async (t) => {
    const { app, state } = await sharedFixture(t)
    const result = await app.section("before", { key: "list", anchor: first, workspace: third })
    assert.ok(result.ok)
    assert.deepEqual(
      result.layout.rows.map((row) => row.id),
      [second, third, first]
    )
    assert.deepEqual(
      state.writes.map((w) => w.path),
      ["/v1/workspaces/" + third]
    )
    assert.deepEqual((await state.launch()).view.pinned, [third, first])
  })

  test("a changed section cancels a stale rename and the next poll adopts the other window's layout", async (t) => {
    const { app, state, start } = await sharedFixture(t)
    const remote = await state.launch()
    const next = await remote.section("rename", { key: later, title: "From my phone" })
    assert.ok(next.ok)
    assert.deepEqual(await app.section("rename", { key: later, title: "Old menu" }), sectionFailed)
    const reply = await app.poll()
    assert.ok(reply.ok)
    assert.notEqual(reply.layout.revision, start.layout.revision)
    assert.equal(reply.layout.sections[0].title, "From my phone")
    assert.deepEqual(reply.pinned, [first, third])
    assert.deepEqual(
      await app.section("delete", { key: later, revision: start.layout.revision }),
      sectionFailed
    )
    assert.equal(state.writes.length, 1)
    assert.ok((await app.section("rename", { key: later, title: "Reviewed" })).ok)
  })

  test("a sync change event wakes a previously quiet sidebar without echoing writes", async (t) => {
    const { app, state } = await sharedFixture(t)
    assert.equal((await app.poll()).layout, undefined)
    const before = state.server.requests.filter((line) => line === "GET " + groups).length
    assert.equal((await app.poll()).unchanged, true)
    assert.equal(state.server.requests.filter((line) => line === "GET " + groups).length, before)
    state.preferences.entries[0] = entry("sidebar.pinnedWorkspaces", [second.toUpperCase()], 2)
    state.navigation.eventCursor++
    const update = await app.poll()
    assert.deepEqual(update.pinned, [second])
    assert.equal((await app.poll()).unchanged, true)
    assert.deepEqual(state.writes, [])
  })

  test("a malformed sync record cannot consume an unrelated workspace rename", async (t) => {
    const { app, state } = await sharedFixture(t)
    state.navigation.eventCursor++
    state.navigation.workspaces[0].name = "Keyboard polish"
    const savedPins = state.preferences.entries[0]
    state.preferences.entries[0] = entry(savedPins.key, [third, third])
    const failed = await app.poll()
    assert.ok(failed.ok)
    assert.equal(failed.section_error, true)
    assert.equal(failed.layout, undefined)
    assert.equal(failed.sidebar.find((row) => row.id === first).name, "Keyboard polish")
    assert.equal((await app.poll()).unchanged, true)
    state.preferences.entries[0] = savedPins
    state.navigation.eventCursor++
    const recovered = await app.poll()
    assert.ok(recovered.ok)
    assert.equal(recovered.section_error, undefined)
    assert.deepEqual(recovered.pinned, [first, third])
    assert.equal(recovered.layout.sections[0].key, later)
    assert.deepEqual(state.writes, [])
  })

  test("an incomplete workspace identity keeps the entire layout local", async (t) => {
    const state = await sidebarServer(t)
    state.navigation.workspaces[1].id = "legacy-home"
    const app = await state.launch()
    assert.equal(app.view.sync_sidebar, undefined)
    assert.deepEqual(await app.section("share"), sectionFailed)
    assert.deepEqual(state.writes, [])
  })

  test("workspaces without positions sort newest first and can move relative to a derived position", async (t) => {
    const state = await sidebarServer(t)
    for (const [index, item] of state.navigation.workspaces.entries()) {
      delete item.sidebarPosition
      item.createdAt = "2026-04-1" + index + "T15:00:00Z"
    }
    const app = await state.launch()
    const sharing = await app.section("share")
    assert.ok(sharing.ok)
    assert.deepEqual(
      sharing.layout.rows.map((row) => row.id),
      [second, third, first]
    )
    const reopened = await state.launch()
    assert.deepEqual(
      reopened.view.workspaces.map((row) => row.id),
      [second, third, first]
    )
    const moved = await app.section("before", { key: "list", workspace: first, anchor: third })
    assert.ok(moved.ok)
    assert.deepEqual(
      moved.layout.rows.map((row) => row.id),
      [second, first, third]
    )
    assert.deepEqual(
      state.writes.map(({ path }) => path),
      ["/v1/workspaces/" + first]
    )
  })

  test("a connection that can only browse stays local even when this machine is sharing", async (t) => {
    const { state } = await sharedFixture(t)
    const reader = await state.launch("read-only")
    assert.equal(reader.view.sync_sidebar, undefined)
    assert.doesNotMatch(reader.view.section_revision, /^shared-/)
    assert.deepEqual(await reader.section("share"), sectionFailed)
    assert.ok((await reader.pin(second, true)).ok)
    const active = await state.launch()
    assert.deepEqual(active.view.pinned, [first, third])
    assert.deepEqual(state.writes, [])
    assert.ok(state.server.requests.every((r) => r.startsWith("GET ")))
  })

  for (const [description, alter] of [
    [
      "workspace replacement",
      (s) => {
        s.navigation.workspaces[0].createdAt = "2026-01-02T00:00:00Z"
      }
    ],
    [
      "workspace archive",
      (s) => {
        s.navigation.workspaces[0].isArchived = true
      }
    ],
    [
      "user change",
      (s) => {
        s.server.pages.get("/v1/info").cloudDeviceId = "elsewhere"
      }
    ],
    [
      "cursor rollback",
      (s) => {
        s.navigation.eventCursor--
      }
    ],
    [
      "foreign server",
      (s) => {
        s.navigation.serverId = "elsewhere"
      }
    ],
    [
      "project replacement",
      (s) => {
        s.navigation.projects[0].createdAt = "2026-04-10T15:00:00Z"
      }
    ],
    [
      "revision drift",
      (s) => {
        s.navigation.workspaces[1].sidebarOrderRevision++
      }
    ],
    [
      "malformed pin list",
      (s) => {
        s.preferences.entries[0].value = [third, third]
      }
    ],
    [
      "ambiguous membership",
      (s) => {
        s.sections.entries.push(structuredClone(s.sections.entries[0]))
      }
    ]
  ])
    test("no write after " + description, async (t) => {
      const { state, app } = await sharedFixture(t)
      alter(state)
      assert.deepEqual(await app.pin(first, false), pinFailed)
      assert.deepEqual(await app.section("rename", { key: later, title: "Changed" }), sectionFailed)
      assert.equal(state.writes.length, 0)
    })

  for (const option of [{ disconnect: true }, { response: {} }, { save: false }, { status: 201 }]) {
    test(
      "missing or unconfirmed receipt stops a cross-section move after its first write " +
        JSON.stringify(option),
      async (t) => {
        const { state, app } = await sharedFixture(t)
        Object.assign(state, option)
        const move = await app.pin(first, false, { key: later, action: "after", anchor: second })
        assert.deepEqual(move, pinFailed)
        assert.deepEqual(
          state.writes.map((w) => w.path),
          ["/v1/workspaces/" + first]
        )
        const update = await app.poll()
        assert.equal(state.writes.length, 1)
        assert.ok(update.ok)
        assert.deepEqual(state.preferences.entries[0].value, [
          third.toUpperCase(),
          hidden,
          first.toUpperCase()
        ])
      }
    )
  }

  test("a lost sync receipt reconciles through polling, and the same edit is never sent twice", async (t) => {
    const { state, app } = await sharedFixture(t)
    state.disconnect = true
    assert.deepEqual(await app.section("create", { title: "Awaiting review" }), sectionFailed)
    assert.deepEqual(await app.section("create", { title: "Awaiting review" }), sectionFailed)
    assert.equal(state.writes.length, 1)
    const updated = await app.poll()
    assert.equal(updated.layout.sections.at(-1).title, "Awaiting review")
    assert.equal(state.writes.length, 1)
  })
})
