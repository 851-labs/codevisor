import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { lstatSync, symlinkSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"

import { later as time, sessionId, setSession } from "../delivery-fixture.mjs"
import { localProfile } from "./profile.mjs"
import { entry, later, projects, sidebarServer } from "./sidebar-sync-fixture.mjs"

const [first, second, third] = projects

async function connected(t) {
  const state = await sidebarServer(t)
  const app = await state.launch()
  assert.ok((await app.section("share")).ok)
  return { app, state }
}

describe("shared layout consistency", { skip: process.platform === "win32" }, () => {
  test("two local readers cannot both publish edits based on the same pins", async (t) => {
    const { app, state } = await connected(t)
    const other = await state.launch()
    const [left, right] = await Promise.all([app.pin(first, false), other.pin(second, true)])
    assert.equal([left, right].filter((r) => r.ok).length, 1)
    assert.equal(state.writes.length, 1)
    const winner = left.ok ? left : right
    const loser = left.ok ? other : app
    const update = await loser.poll()
    assert.deepEqual(update.pinned, winner.pinned)
    const retry = await loser.pin(left.ok ? second : first, left.ok)
    assert.ok(retry.ok)
    assert.deepEqual(retry.pinned, [second, third])
    assert.equal(state.writes.length, 2)
  })

  test("a simultaneous position edit requires a fresh snapshot before another workspace can move", async (t) => {
    const { app, state } = await connected(t)
    const other = await state.launch()
    const change = { key: "pinned", action: "before", anchor: first }
    const [left, right] = await Promise.all([
      app.pin(third, true, change),
      other.pin(third, true, change)
    ])
    assert.equal([left, right].filter((r) => r.ok).length, 1)
    assert.equal(state.writes.length, 1)
    assert.equal(state.writes[0].path, "/v1/workspaces/" + third)
    const loser = left.ok ? other : app
    const reply = await loser.poll()
    assert.deepEqual(reply.pinned, [third, first])
    assert.ok((await loser.pin(first, true, { ...change, anchor: third })).ok)
    assert.equal(state.writes.length, 2)
  })

  test(
    "separate Mac processes cannot hold the same sync lease",
    { skip: process.platform !== "darwin" },
    async (t) => {
      const { server } = await sidebarServer(t)
      const current = localProfile(server.home, "sidebar-sync")
      const acquire = () => current().acquire()
      const release = acquire()
      function other() {
        const file = new URL("./profile.mjs", import.meta.url)
        const code =
          "import {localProfile} from " +
          JSON.stringify(file.href) +
          '\ntry { const release=localProfile(process.argv[1],"sidebar-sync")().acquire(); release() }catch(e){if(e.code!=="EAGAIN")throw e; process.exitCode=80}'
        return spawnSync(process.execPath, ["--input-type=module", "-e", code, server.home], {
          encoding: "utf8"
        })
      }
      try {
        const result = other()
        assert.equal(result.status, 80, result.stderr)
        assert.throws(acquire, /busy/)
      } finally {
        release()
      }
      const result = other()
      assert.equal(result.status, 0, result.stderr)
      const path = join(
        server.home,
        "Library",
        "Application Support",
        "Codevisor Blood",
        "sidebar-sync.json.lock"
      )
      assert.equal(lstatSync(path).mode & 0o777, 0o600)
      unlinkSync(path)
      symlinkSync(join(server.home, "invalid"), path)
      assert.throws(acquire)
    }
  )

  test("archiving elsewhere disables that pin while other workspaces stay editable", async (t) => {
    const { app, state } = await connected(t)
    const archived = state.navigation.workspaces[2]
    archived.isArchived = true
    archived.archivedAt = "2026-04-16T15:20:00Z"
    state.navigation.eventCursor++
    const updated = await app.poll()
    assert.ok(updated.ok)
    assert.deepEqual(updated.layout.rows.at(-1), { id: third, section: "list", fixed: true })
    assert.deepEqual(updated.pinned, [first])
    assert.equal((await app.pin(third, false)).ok, false)
    assert.equal((await app.section("assign", { key: later, workspace: third })).ok, false)
    assert.deepEqual(state.writes, [])
    const pin = await app.pin(second, true)
    assert.deepEqual(pin.pinned, [first, second])
    assert.equal(state.writes.length, 1)
    archived.isArchived = false
    delete archived.archivedAt
    state.navigation.eventCursor++
    const restored = await app.poll()
    assert.deepEqual(restored.pinned, [first, second, third])
    assert.equal(restored.layout.rows.at(-1).fixed, undefined)
    assert.equal(state.writes.length, 1)
  })
})

async function archiving(t) {
  const state = await sidebarServer(t)
  const { routes, sections, navigation } = state
  const member = "member:" + first
  sections.entries.push(entry(member, { section: later.slice(8) }))
  routes["GET /v1/projects/project/worktrees"] = () => ({ status: 200, body: [] })
  routes["POST /v1/sessions/wait"] = () => ({
    status: 200,
    body: {
      timedOut: false,
      sessions: [{ id: sessionId, sidebarState: "idle" }]
    }
  })
  const change = (page, isArchived) => {
    const status = { isArchived, archivedAt: isArchived ? time : undefined }
    Object.assign(page.navigation.workspaces[0], status)
    setSession(page, status)
    navigation.eventCursor++
  }
  routes["POST /v1/workspaces/" + first + "/archive"] = (_, page) => {
    change(page, true)
    return { status: 200, body: { workspaceId: first, archived: true } }
  }
  routes["PATCH /v1/workspaces/" + first] = (_, page) => {
    change(page, false)
    return { status: 200, body: navigation.workspaces[0] }
  }
  const app = await state.launch()
  async function move(archived) {
    const request = (ticket) =>
      "@archive:" + JSON.stringify({ id: first, name: "Release checklist", archived, ticket })
    const review = await app.client.archive(request(""))
    assert.equal(review.delivery, "review")
    return app.client.archive(request(review.ticket))
  }
  return { app, state, move, member }
}

describe("archiving shared placement", { skip: process.platform === "win32" }, () => {
  test("a confirmed archive clears just that workspace's pin and membership before restore", async (t) => {
    const { app, state, move, member } = await archiving(t)
    assert.ok((await app.section("share")).ok)
    const result = await move(false)
    assert.equal(result.delivery, "complete")
    assert.equal(result.pin_error, false)
    assert.deepEqual(result.pinned, [third])
    assert.deepEqual(
      state.writes.map((x) => x.path),
      ["/v1/sync/client-preferences", "/v1/sync/workspace-sections"]
    )
    assert.ok(state.sections.entries.find((e) => e.key === member).deleted)
    assert.ok(state.sections.entries.some((e) => e.key === "member:" + second && !e.deleted))
    const restored = await move(true)
    assert.equal(restored.delivery, "complete")
    assert.deepEqual(restored.pinned, [third])
    assert.equal(restored.workspace.section, "list")
    assert.equal(state.writes.length, 2)
  })
  test("archiving in the local layout leaves both shared documents untouched", async (t) => {
    const { move, state } = await archiving(t)
    assert.equal((await move(false)).delivery, "complete")
    assert.deepEqual(state.writes, [])
  })
  test("a lost pin receipt reports the placement failure separately from the completed archive", async (t) => {
    const { app, state, move } = await archiving(t)
    assert.ok((await app.section("share")).ok)
    state.disconnect = true
    const archived = await move(false)
    assert.equal(archived.delivery, "complete")
    assert.equal(archived.pin_error, true)
    assert.equal(state.writes.length, 1)
    await app.poll()
    assert.equal(state.writes.length, 1)
  })
})
