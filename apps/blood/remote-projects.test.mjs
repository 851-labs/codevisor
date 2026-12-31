import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac, fixture, prepared, choice } from "./machine-reader-fixture.mjs"
import { directoryWrite } from "./remote-directories.mjs"
import { folderOffice } from "./remote-folder-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { sandbox } from "./remote-side-fixture.mjs"

function call(f, op, fields = {}) {
  return f.relay("@directory:" + JSON.stringify({ op, ...fields }))
}

async function open(t) {
  const f = await activeOffice(t)
  const site = folderOffice(f.data)
  const first = await call(f, "browse")
  assert.equal(first.ok, true)
  const { directory } = first
  assert.equal(directory.path, site.home)
  function step(folder, op, fields = {}) {
    return call(f, op, { key: folder.key, ...fields })
  }
  const use = (folder) => step(folder, "use", { confirmed: true })
  async function go(folder, value) {
    const result = await step(folder, "go", { value })
    assert.equal(result.ok, true)
    assert.equal(result.key, folder.key)
    return result.directory
  }
  return { f, site, directory, step, use, go }
}

test(
  "the remote browser lists only folders on the selected host, marks repositories and follows issued choices",
  mac,
  async (t) => {
    const { f, site, directory, step, go } = await open(t)
    assert.deepEqual(directory.entries, [
      { name: "project", git: true },
      { name: "Garden + 芽", git: false },
      { name: "Drafts", git: false }
    ])
    const child = (await step(directory, "child", { index: 1 })).directory
    assert.equal(child.path, site.garden)
    assert.notEqual(child.key, directory.key)
    assert.equal((await step(directory, "child", { index: 0 })).ok, false)
    const parent = (await step(child, "up")).directory
    assert.equal(parent.path, site.home)
    const hidden = (await step(parent, "hidden")).directory
    assert.equal(hidden.entries[2].name, ".cache")
    const root = await go(hidden, "/")
    assert.equal(root.path, "/")
    assert.equal((await step(root, "up")).ok, false)
    const returned = await go(root, " ~/Garden + 芽/ ")
    assert.equal(returned.path, site.garden)
    assert.equal((await step(returned, "home")).directory.path, site.home)
    assert.ok(site.reads.includes("fs/list?path=%2Fsrv%2Fa+studio%2FGarden+%2B+%E8%8A%BD"))
    assert.deepEqual(site.writes, [])
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  }
)

test(
  "a remote registration requires the chosen path and installs the server project for launch",
  mac,
  async (t) => {
    const { f, site, directory, go, use, step } = await open(t)
    const selected = await go(directory, site.garden)
    for (const payload of [{}, { confirmed: false }, { confirmed: true, path: "/other" }])
      assert.equal((await step(selected, "use", payload)).ok, false)
    assert.deepEqual(site.writes, [])
    const reply = await use(selected)
    assert.equal(reply.ok, true)
    assert.equal(reply.key, selected.key)
    assert.equal(reply.project_page.selected, "garden-1")
    assert.deepEqual(reply.project_page.projects, f.room.snapshot().projects)
    assert.ok(
      reply.project_page.projects.some(
        (project) => project.name === "Garden + 芽" && !project.unavailable
      )
    )
    assert.equal((await use(selected)).ok, false)
    assert.deepEqual(site.writes, [
      { method: "POST", route: "projects", body: { folderPath: site.garden } }
    ])
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  }
)

test(
  "choosing an existing registration opens its original project without creating a second one",
  mac,
  async (t) => {
    const { site, directory, go, use } = await open(t)
    const selected = await go(directory, "~/project")
    assert.equal((await use(selected)).project_page.selected, "project")
    assert.deepEqual(site.writes, [])
  }
)

test("a new folder opens on the same host only after confirmation and readback", mac, async (t) => {
  const { site, directory, step, use } = await open(t)
  const value = "Spring Area"
  assert.equal((await step(directory, "create", { value })).ok, false)
  const result = await step(directory, "create", { confirmed: true, value })
  const path = site.home + "/" + value
  assert.equal(result.directory.path, path)
  assert.deepEqual(site.writes, [{ method: "POST", route: "fs/mkdir", body: { path } }])
  assert.equal((await step(directory, "create", { confirmed: true, value })).ok, false)
  assert.equal((await use(result.directory)).ok, true)
  assert.deepEqual(site.writes[1], {
    method: "POST",
    route: "projects",
    body: { folderPath: path }
  })
})

test(
  "a closed browser, foreign session or changed cloud account cannot submit a previously displayed choice",
  mac,
  async (t) => {
    const { site, directory, step, use, f } = await open(t)
    const other = await open(t)
    assert.equal((await other.use(directory)).ok, false)
    assert.equal((await step(directory, "close")).ok, true)
    assert.equal((await use(directory)).ok, false)
    const latest = (await call(f, "browse")).directory
    f.account.userId = "replacement"
    assert.equal((await use(latest)).ok, false)
    assert.deepEqual(site.writes, [])
    assert.deepEqual(other.site.writes, [])
  }
)

test(
  "an office folder that became a link or has an ambiguous ancestor is never registered",
  mac,
  async (t) => {
    const { site, directory, go, use, f } = await open(t)
    const selected = await go(directory, site.garden)
    site.links.add(site.home)
    assert.equal((await use(selected)).ok, false)
    site.links.clear()
    site.folders.add("/srv/A Studio")
    const next = await go((await call(f, "browse")).directory, site.garden)
    assert.equal((await use(next)).ok, false)
    assert.deepEqual(site.writes, [])
  }
)

test(
  "folder routes reject sandbox escape, ambiguous query strings, injected paths and extra write fields",
  mac,
  async (t) => {
    const f = await sandbox(t)
    const site = folderOffice(f.data)
    assert.equal((await call(f, "browse")).ok, false)
    assert.deepEqual(site.reads, [])
    for (const route of [
      "fs/list",
      "fs/list?path=%2F",
      "fs/list?showHidden=true",
      "fs/list?path=%2Ftest&showHidden=true"
    ]) {
      assert.equal(remoteRoute(route, "GET"), false, route)
      assert.equal(remoteRoute(route, "GET", false, true), true, route)
      assert.equal(remoteRoute(route, "GET", true, true), false, route)
    }
    for (const route of [
      "fs/list?path=/",
      "fs/list?path=~",
      "fs/list?hidden=true",
      "fs/list?path=%2F..",
      "fs/list?path=%2Fone&path=%2Ftwo",
      "fs/list?showHidden=false"
    ])
      assert.equal(remoteRoute(route, "GET"), false, route)
    for (const route of ["fs/mkdir", "projects"]) {
      assert.equal(remoteRoute(route, "POST", true), false)
      assert.equal(remoteRoute(route, "POST"), false)
      assert.equal(remoteRoute(route, "POST", false, true), true)
      assert.equal(remoteRoute(route, "POST", true, true), false)
    }
    for (const path of [
      "/",
      "a",
      "/one/../other",
      "/some\u0000where",
      "/srv//oops",
      "/test\\etc",
      "/some\u202epath",
      "/trail/"
    ]) {
      assert.equal(directoryWrite("POST", "fs/mkdir", { path }), false, path)
      assert.equal(directoryWrite("POST", "projects", { folderPath: path }), false, path)
    }
    assert.equal(directoryWrite("POST", "projects", { folderPath: "/srv", extra: 1 }), false)
    assert.equal(directoryWrite("PUT", "fs/mkdir", { path: "/srv" }), false)
  }
)

test(
  "the entire remote directory remains reachable outside the first display page",
  mac,
  async (t) => {
    const { site, directory, step } = await open(t)
    for (let i = 0; i < 125; i++) site.folders.add(site.home + "/Survey " + i)
    const first = (await step(directory, "refresh")).directory
    assert.equal(first.total, 128)
    assert.equal(first.entries.length, 64)
    const last = (await step(first, "next")).directory
    assert.equal(last.offset, 64)
    assert.equal(last.entries.length, 64)
    assert.equal((await step(first, "child", { index: 0 })).ok, false)
    assert.equal((await step(last, "next")).ok, false)
    assert.equal((await step(last, "child", { index: 64 })).ok, false)
    const final = await step(last, "child", { index: 63 })
    assert.equal(final.directory.path, site.home + "/Survey 124")
    assert.deepEqual(site.writes, [])
  }
)

test(
  "the connected picker withholds malformed listings and retains the last good location",
  mac,
  async (t) => {
    const { site, directory, step } = await open(t)
    const mutations = [
      (value) => (value.parent = "/different"),
      (value) => (value.path = "/different"),
      (value) => value.entries.push({ ...value.entries[0] }),
      (value) => (value.entries[0].isGitRepo = "false"),
      (value) => (value.entries[1].path = "/other-folder")
    ]
    for (const mutate of mutations) {
      site.list = (_route, value) => mutate(value)
      const got = await step(directory, "refresh")
      assert.deepEqual(got, { route: "@directory", ok: false })
    }
    site.list = undefined
    assert.equal((await step(directory, "refresh")).directory.path, site.home)
    assert.deepEqual(site.writes, [])
  }
)

test("typed directory paths are never sent as ambiguous or noncanonical paths", mac, async (t) => {
  const { directory, step, site } = await open(t)
  const count = site.reads.length
  for (const value of [
    "/one/../two",
    "//Server/path",
    "~/../../other",
    "relative",
    "~/..",
    "/root\\folder",
    "/trick\u202eend",
    "/a\u0000b"
  ]) {
    assert.equal((await step(directory, "go", { value })).ok, false)
  }
  assert.equal(site.reads.length, count)
  for (const path of [
    "fs/list?path=/",
    "fs/list?path=%2F&path=%2F",
    "fs/list?showHidden=false",
    "fs/list?path=%2F%2E%2E"
  ]) {
    assert.equal(remoteRoute(path, "GET", false, true), false)
  }
})

test(
  "the remote picker checks new folder collisions, names and mismatched acknowledgements",
  mac,
  async (t) => {
    const { site, f, step } = await open(t)
    for (const value of [".", "..", "one/two", "two\\three", "trailing ", ".cache", "PROJECT"]) {
      const page = (await call(f, "browse")).directory
      assert.equal((await step(page, "create", { confirmed: true, value })).ok, false)
    }
    assert.deepEqual(site.writes, [])
    site.created = () => ({ status: 201, value: { path: site.home + "/elsewhere" } })
    const page = (await call(f, "browse")).directory
    assert.equal((await step(page, "create", { confirmed: true, value: "Mine" })).ok, false)
    assert.equal(site.writes.length, 1)
    assert.equal((await step(page, "create", { confirmed: true, value: "Mine" })).ok, false)
    assert.equal(site.writes.length, 1)
  }
)

test(
  "an unconfirmed registration reconciles from the host without sending another create",
  mac,
  async (t) => {
    const { site, directory, go, use, f } = await open(t)
    site.result = () => ({ status: 502, value: {} })
    const selected = await go(directory, site.garden)
    const reply = await use(selected)
    assert.equal(reply.ok, true)
    assert.equal(reply.project_page.selected, "garden-1")
    const again = await go((await call(f, "browse")).directory, site.garden)
    assert.equal((await use(again)).ok, true)
    assert.equal(site.writes.length, 1)
  }
)

test(
  "an uncertain remote folder add cannot be dispatched twice after reopening",
  mac,
  async (t) => {
    const { site, directory, go, use, f } = await open(t)
    site.reject = true
    assert.equal((await use(await go(directory, site.garden))).ok, false)
    const again = await go((await call(f, "browse")).directory, site.garden)
    assert.equal((await use(again)).ok, false)
    assert.equal(site.writes.length, 1)
    assert.deepEqual(f.local, [])
  }
)

test(
  "a mismatched creation receipt cannot install a different project in New Chat",
  mac,
  async (t) => {
    const { site, directory, go, use, f } = await open(t)
    site.result = (project) => ({ status: 201, value: { ...project, id: "replacement" } })
    assert.equal((await use(await go(directory, site.garden))).ok, false)
    assert.equal(f.room.snapshot().projects.length, 1)
    const again = await go((await call(f, "browse")).directory, site.garden)
    assert.equal((await use(again)).ok, false)
    assert.equal(site.writes.length, 1)
  }
)

test(
  "choosing a second checkout of the same repository never opens its first checkout",
  mac,
  async (t) => {
    const { site, directory, go, use, f } = await open(t)
    const source = f.nav.projects[0]
    site.git.add(site.garden)
    site.result = (project) => {
      project.repoKey = source.repoKey
      project.repoUrl = source.repoUrl
      project.name = source.name
      return { status: 201, value: project }
    }
    const reply = await use(await go(directory, site.garden))
    assert.equal(reply.project_page.selected, "garden-1")
    assert.equal(reply.project_page.projects.length, 2)
    assert.equal(new Set(reply.project_page.projects.map((p) => p.name)).size, 2)
    assert.ok(reply.project_page.projects.every((p) => p.git && !p.unavailable))
  }
)

test(
  "the verified remote location becomes the actual first prompt checkout and survives reopening",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { machine_page: page } = await f.join()
    const site = folderOffice(f.data)
    const relay = (line) => f.next("@peer:" + page.key + ":" + line)
    const initial = await call({ relay }, "browse")
    const folder = await call({ relay }, "child", { key: initial.directory.key, index: 1 })
    assert.equal(folder.directory.path, site.garden)
    const confirmation = await call({ relay }, "use", {
      key: folder.directory.key,
      confirmed: true
    })
    const selection = { ...choice, project: confirmation.project_page.selected }
    assert.equal(selection.project, "garden-1")
    await prepared(f.next, page.key, selection)
    const text = "Review this folder."
    const result = await relay(
      "@launch:" +
        JSON.stringify({
          ...selection,
          text,
          effort: "high",
          ticket: page.launch,
          retry: false,
          files: []
        })
    )
    assert.equal(result.delivery, "accepted")
    assert.equal(f.data.session.projectId, selection.project)
    assert.equal(f.data.session.cwd, site.garden)
    assert.equal((await relay(result.workspace.home.id)).lines[0].text, text)
    const again = await f.join()
    assert.ok(again.project_page.projects.some((p) => p.id === selection.project))
    assert.equal(again.machine_page.workspaces[0].home.id, result.workspace.home.id)
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
  }
)
