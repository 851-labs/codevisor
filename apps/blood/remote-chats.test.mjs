import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { relayLibraries } from "./mac/relay-fixture.mjs"
import { opening, submission } from "./reader.mjs"
import { remoteFixture } from "./remote-chat-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

const lib = await relayLibraries()
const mac = { skip: process.platform === "win32", timeout: 60000 }
const choice = { harness: "codex", model: "large", project: "project" }
const first = "Check the build log."
const prompt = { ...choice, effort: "high", text: first, retry: false, files: [] }

async function setup(t, options = {}) {
  const fixture = await remoteFixture(lib, { git: true, echo: true, ...options })
  const room = await fixture.connect()
  t.after(room.close)
  const snapshot = room.snapshot()
  return { ...fixture, room, snapshot }
}

async function discover(room, fields = {}) {
  const selected = { ...choice, ...fields }
  const route = "@parameters:" + JSON.stringify(selected)
  await room.open("@models-refresh")
  for (const key of ["@models", route]) {
    for (let step = 0; step < 100; step++) {
      const result = await room.open(key)
      if (!result.waiting) {
        assert.equal(result.ok, true)
        assert.equal(result.catalog[0]?.id, selected.harness)
        break
      }
      await setImmediate()
      assert.ok(step < 99)
    }
  }
}

function launch({ snapshot, room }, fields = {}) {
  return opening(
    "@launch:" + JSON.stringify({ ...prompt, ticket: snapshot.launch, ...fields }),
    room.callbacks.start
  )
}

function follow(room, reply, text) {
  return submission(
    "@send:" +
      JSON.stringify({ session: reply.route, ticket: reply.ticket, text, retry: false, files: [] }),
    room.callbacks.submit
  )
}

test(
  "a remote project, fresh configuration, launch, reopen and follow-up all use the verified machine",
  mac,
  async (t) => {
    const f = await setup(t)
    const { room, data, pair, snapshot } = f
    assert.equal(snapshot.machine, "Upstairs")
    assert.deepEqual(
      snapshot.projects.map((p) => p.name),
      ["Lake Studio"]
    )
    assert.deepEqual(snapshot.workspaces, [])
    assert.equal(snapshot.projects[0].git, true)
    assert.deepEqual(data.log, [])
    await discover(room)
    assert.ok(data.inspections.includes("/srv/a studio/project"))
    const opened = await launch(f)
    assert.equal(opened.delivery, "accepted")
    assert.deepEqual(await launch(f), opened)
    assert.equal(opened.workspace.browser_disabled, true)
    assert.equal(opened.workspace.home.id, data.session.id)
    assert.equal(data.session.harnessAccountId, "sample-account")
    assert.equal(data.session.cwd, data.path)
    assert.deepEqual(
      data.log.map((row) => row.route),
      ["workspaces", "sessions/" + data.session.id + "/prompt"]
    )
    assert.notEqual(room.snapshot().launch, snapshot.launch)
    const page = await room.open(data.session.id)
    assert.ok(page.ticket)
    assert.deepEqual(
      page.lines.map((item) => item.text),
      [first, "Checked the Lake Studio workspace on Upstairs."]
    )
    assert.doesNotMatch(JSON.stringify(page), /sample-account|upstairs-pc|\/srv\/a studio/)
    assert.equal((await follow(room, page, "Anything else?")).delivery, "accepted")
    assert.equal(data.log.length, 3)
    assert.equal(data.log[2].body.text, "Anything else?")
    assert.equal(data.log[2].route, data.log[1].route)
    assert.deepEqual(pair.errors, [])
    room.close()
    const next = await f.connect()
    t.after(next.close)
    assert.equal(next.snapshot().workspaces[0].home.id, data.session.id)
    const updated = await next.open(data.session.id)
    assert.equal(updated.lines[2].text, "Anything else?")
    await assert.rejects(room.open(data.session.id))
    assert.equal(data.log.length, 3)
  }
)

test(
  "projectless launch creates scratch only at Send and retains a single workspace",
  mac,
  async (t) => {
    const f = await setup(t)
    await discover(f.room, { project: "" })
    assert.deepEqual(f.data.log, [])
    const result = await launch(f, { project: "" })
    assert.equal(result.delivery, "accepted")
    assert.deepEqual(
      f.data.log.map((r) => r.route),
      ["projects/scratch", "workspaces", "sessions/" + f.data.session.id + "/prompt"]
    )
    assert.equal(f.data.session.cwd, "/srv/a studio/scratch")
    assert.deepEqual(await launch(f, { project: "" }), result)
    assert.equal(f.data.log.length, 3)
  }
)

test(
  "a new remote worktree finishes setup before inspecting the checked out model and prompting",
  mac,
  async (t) => {
    const f = await setup(t)
    await discover(f.room)
    const result = await launch(f, { run_location: "newWorktree" })
    assert.equal(result.delivery, "accepted")
    assert.equal(f.data.session.worktreeName, "bluebell")
    assert.equal(f.data.session.cwd, f.data.worktree.path)
    assert.ok(f.data.inspections.includes(f.data.worktree.path))
    assert.deepEqual(
      f.data.log.map((row) => row.route),
      [
        "projects/project/worktree-setups",
        "workspaces",
        "sessions/" + f.data.session.id + "/prompt"
      ]
    )
  }
)

test(
  "a different account or moved project after model inspection blocks an opening before any write",
  mac,
  async (t) => {
    for (const change of [
      (f) => {
        f.data.nav.projects[0].locations[0].folderPath += "-moved"
      },
      (f) => {
        f.data.models.harnesses[0].harness.auth.activeAccountId = "replacement"
      },
      (f) => {
        f.account.userId = "replacement"
      },
      (f) => {
        f.pair.peer.publicKey = lib.generateDeviceKeyPair().publicKey
      },
      (f) => {
        f.pair.peer.online = false
      },
      (f) => {
        f.pair.server.machineId = "new-db"
      }
    ]) {
      const f = await setup(t)
      await discover(f.room)
      change(f)
      const result = await launch(f)
      assert.notEqual(result.delivery, "accepted")
      assert.deepEqual(f.data.log, [])
    }
  }
)

test(
  "reassignment after creation or a lost creation receipt cannot leak or repeat the opening prompt",
  mac,
  async (t) => {
    for (const failure of ["change", "closed"]) {
      let firstReply = true
      const f = await setup(t, {
        beforeReply({ route, socket, data }) {
          if (route === "workspaces" && firstReply) {
            firstReply = false
            if (failure === "change") data.nav.panes[0].resourceId = "changed"
            else socket.terminate()
          }
        }
      })
      await discover(f.room)
      const result = await launch(f)
      assert.notEqual(result.delivery, "accepted")
      assert.deepEqual(
        f.data.log.map((r) => r.route),
        ["workspaces"]
      )
      const second = await launch(f, { retry: true })
      if (failure === "closed") {
        assert.equal(second.delivery, "accepted")
        assert.equal(f.data.log.length, 2)
        assert.equal(f.data.log[1].route, "sessions/" + f.data.session.id + "/prompt")
      } else {
        assert.notEqual(second.delivery, "accepted")
        assert.equal(f.data.log.length, 1)
      }
    }
  }
)

test(
  "a copied wire object never grants access to a remote checkout and local identity still requires a real directory",
  mac,
  async (t) => {
    const f = await setup(t)
    await discover(f.room)
    await launch(f)
    const route = f.room.routes.get(f.data.session.id)
    assert.equal(checkoutIdentity(route.root, route).path, f.data.path)
    assert.throws(() => checkoutIdentity(route.root, JSON.parse(JSON.stringify(route))))
    assert.throws(() => checkoutIdentity(route.root))
    assert.throws(() => checkoutIdentity("/srv/../root", route))
    f.data.nav.checkouts[0].path = "/srv/other"
    await assert.rejects(f.room.open(route.id))
    assert.equal(f.data.log.length, 2)
  }
)

test(
  "a dropped session can be reopened on the original machine but never a new database",
  mac,
  async (t) => {
    const f = await setup(t)
    await discover(f.room)
    const { workspace } = await launch(f)
    f.pair.sockets[0].terminate()
    const reply = await f.room.open(workspace.home.id)
    assert.equal(reply.lines[0].text, first)
    assert.equal(f.pair.sockets.length, 2)
    f.pair.sockets[1].terminate()
    f.pair.server.machineId = "new-database"
    await assert.rejects(f.room.open(workspace.home.id))
    assert.equal(f.pair.sockets[2].closed, 1)
    assert.equal(f.data.log.length, 2)
  }
)

test("remote chat requests cannot enter machine administration or the local file APIs", () => {
  for (const path of [
    "info?auth=test",
    "/info",
    "../../projects",
    "projects/../../../mcps",
    "sessions/a/../b",
    "sessions/a/cancel#",
    "cloud",
    "mcps",
    "bots",
    "storage",
    "fs/file?path=abc",
    "sync/settings",
    "machines",
    "update/apply",
    "plugins/app",
    "sessions/a/agent",
    "sessions/a/queue/%2F",
    "sessions/a/prompt?x=1",
    "capabilities?x=\\y",
    "https://example.test/"
  ]) {
    for (const method of ["GET", "PATCH", "POST", "DELETE", "PUT"])
      assert.equal(remoteRoute(path, method), false, path)
  }
})
