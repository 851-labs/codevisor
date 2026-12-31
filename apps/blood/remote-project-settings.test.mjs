import assert from "node:assert/strict"
import { test } from "node:test"

import { activeOffice, choice, fixture, mac, prepared } from "./machine-reader-fixture.mjs"
import {
  base,
  release,
  cloneLocation,
  projectBranches,
  projectSettingsFixture,
  volume
} from "./remote-project-settings-fixture.mjs"
import { remoteSettingsStatus } from "./remote-settings.mjs"
import { action, finish, line, page, start } from "./settings-transport-fixture.mjs"
import { settingsTransport } from "./settings-transport.mjs"

const tab = "projectLocations"
const path = "projects/project"
const change = { worktreeBase: release }
const branch = "origin/release/2026"
const workspace = "/Users/me/Designs"
const status = (method, url, body) =>
  remoteSettingsStatus("projects", method, url, JSON.stringify(body))

test("the settings relay recognizes branch, clone and storage operations only", () => {
  for (const url of ["info", "storage", cloneLocation, "navigation", "fs/list", projectBranches])
    assert.equal(status("GET", url), 200)
  for (const [method, url, body] of [
    ["PATCH", path, change],
    ["PUT", "storage", { diskId: volume }],
    ["DELETE", "storage/move"],
    ["PUT", cloneLocation, { baseFolder: null }],
    ["PUT", cloneLocation, { baseFolder: "~/Design" }]
  ]) {
    assert.equal(status(method, url, body), 200)
    assert.equal(remoteSettingsStatus("plugins", method, url, JSON.stringify(body)), undefined)
  }
})

test("project settings reject ambiguous targets, commands, and unsupported edits", () => {
  for (const [method, url, body] of [
    ["GET", "projects/../git/branches"],
    ["GET", "projects/a%2Fb/git/branches"],
    ["GET", "projects/clone-settings/git/branches"],
    ["GET", "navigation", {}],
    ["GET", "fs/list?path=/"],
    ["GET", "storage/move"],
    ["GET", "navigation?"],
    ["DELETE", path],
    ["DELETE", "storage/move", {}],
    ["POST", "projects", { path: "/work" }],
    ["PATCH", path, { worktreeBase: { remote: "origin", branch: "HEAD" } }],
    ["PATCH", path, { worktreeBase: { remote: "../", branch: "next" } }],
    ["PATCH", path, { worktreeBase: { ...release, isDefault: true } }],
    ["PATCH", path, { ...change, name: "Other" }],
    ["PATCH", "projects/a/b", change],
    ["PUT", cloneLocation, { baseFolder: "~/../site" }],
    ["PUT", cloneLocation, { baseFolder: "~/src", extra: "foo" }],
    ["PUT", "storage", { diskId: "/" }],
    ["PUT", "storage", { diskId: "home", confirm: true }],
    ["PUT", "storage/move", { diskId: volume }]
  ])
    assert.equal(status(method, url, body), undefined, url)
})

function sameRepo(id = "site") {
  const createdAt = "2026-04-21T15:00:00.000Z"
  return {
    id,
    name: "Lake Studio",
    origin: "codevisor",
    repoKey: "example.com/office/sketch",
    createdAt,
    locations: [
      {
        id: "loc-" + id,
        serverId: "this-mac",
        folderPath: workspace,
        projectId: id,
        createdAt,
        isGitRepository: true
      }
    ]
  }
}

async function office(t, source) {
  const f = source ?? (await activeOffice(t))
  const remote = projectSettingsFixture(f.data)
  const local = { eventCursor: 1, projects: [sameRepo()] }
  const writes = []
  const reads = []
  const home = { baseFolder: "/Users/me/Projects", defaultBaseFolder: "/Users/me/Codevisor" }
  const checkedRead = async (url) => {
    reads.push(url)
    if (url === "navigation") return structuredClone(local)
    if (url === "projects/site/git/branches")
      return [
        { ...base, isDefault: true },
        { ...release, isDefault: false },
        { remote: "origin", branch: "local", isDefault: false }
      ]
    if (url === "storage") throw Object.assign(new Error("Missing"), { status: 404 })
    if (url === cloneLocation) return structuredClone(home)
    throw new Error("Unexpected request")
  }
  t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
    writes.push({ method, url, body: JSON.parse(body) })
    if (url !== "http://127.0.0.1:0/v1/projects/site" || method !== "PATCH")
      throw new Error("Unexpected write")
    local.eventCursor++
    local.projects[0].worktreeBase = JSON.parse(body).worktreeBase
    return Response.json(local.projects[0])
  })
  const open = settingsTransport({
    ...f.api,
    record: { port: 0 },
    checkedRead,
    refresh: () => {},
    connections: () => f.fleet,
    projects: {
      bindSettings(id) {
        if (id !== "site") throw new Error("Unlisted project")
        return { listing: () => checkedRead("navigation") }
      }
    },
    info: { ...f.api.info, platform: "darwin", version: "1" }
  })
  const initial = () => page(open, start(tab))
  const visit = (panel, name) => page(open, action(panel, name))
  const details = async () => visit(await initial(), "Locations")
  return { ...f, remote, local, reads, writes, open, initial, visit, details }
}

function rowAction(panel, label, title) {
  const row = panel.groups.flatMap((g) => g.rows).find((item) => item.title === label)
  assert.ok(row, label)
  return action({ ...panel, actions: [], groups: [{ rows: [row] }] }, title)
}

function groupAction(panel, label, title) {
  const group = panel.groups.find((item) => item.title === label)
  assert.ok(group, label)
  return action({ ...panel, actions: [], groups: [group] }, title)
}

test(
  "project locations group matching repositories and list storage by computer",
  mac,
  async (t) => {
    const f = await office(t)
    const overview = await f.initial()
    assert.deepEqual(
      overview.groups[0].rows.map((r) => [r.title, r.value]),
      [["Lake Studio", "2 locations"]]
    )
    assert.deepEqual(
      overview.groups[1].rows.map((r) => [r.title, r.value]),
      [
        ["This Mac", "Clone location"],
        ["Upstairs", "Internal SSD"]
      ]
    )
    const panel = await f.visit(overview, "Locations")
    assert.deepEqual(
      panel.groups.map((g) => g.title),
      ["This Mac", "Upstairs"]
    )
    assert.equal(panel.groups[0].rows[0].title, workspace)
    assert.equal(panel.groups[1].rows[0].title, f.data.path)
    assert.deepEqual(f.remote.reads, ["storage", "storage"])
    assert.deepEqual(f.remote.writes, [])
  }
)

test(
  "branch changes use the selected project and reconnect with the saved base",
  mac,
  async (t) => {
    const f = await office(t)
    const request = groupAction(await f.details(), "Upstairs", "Branches…")
    assert.equal(request.confirmed, true)
    assert.equal((await f.open(line({ ...request, confirmed: false }))).ok, false)
    assert.ok(!f.remote.reads.includes(projectBranches))
    const list = await page(f.open, request)
    const apply = rowAction(list, branch, "Set Base")
    const result = await page(f.open, apply)
    assert.match(result.note, /Saved/)
    assert.deepEqual(f.remote.writes, [{ method: "PATCH", path, body: change }])
    assert.deepEqual(f.writes, [])
    assert.equal((await f.open(line(apply))).ok, false)
    const back = await page(f.open, { ...start(tab), token: result.token })
    assert.match(back.groups[1].rows[0].detail, /release\/2026/)
  }
)

test("only shared remote branches align across computers", mac, async (t) => {
  const f = await office(t)
  const panel = await f.visit(await f.details(), "All Computers…")
  assert.deepEqual(
    panel.groups[1].rows.map((r) => r.title),
    ["origin/main", branch]
  )
  const apply = rowAction(panel, branch, "Set Base")
  assert.match(JSON.stringify(panel), /This Mac, Upstairs/)
  const result = await page(f.open, apply)
  assert.match(result.note, /Saved/)
  assert.deepEqual(f.remote.writes, [{ method: "PATCH", path, body: change }])
  assert.deepEqual(f.writes, [
    { method: "PATCH", url: "http://127.0.0.1:0/v1/projects/site", body: change }
  ])
})

test(
  "a stale checkout cancels the shared change before either server is updated",
  mac,
  async (t) => {
    const f = await office(t)
    const panel = await f.visit(await f.details(), "All Computers…")
    const apply = rowAction(panel, branch, "Set Base")
    f.data.nav.projects[0].locations[0].folderPath = "/a/replacement"
    assert.equal((await finish(f.open, apply)).ok, false)
    assert.deepEqual(f.writes, [])
    assert.deepEqual(f.remote.writes, [])
  }
)

test("a shared branch disappearing during review prevents the first write", mac, async (t) => {
  const f = await office(t)
  const panel = await f.visit(await f.details(), "All Computers…")
  f.remote.branches = [{ ...base, isDefault: true }]
  const result = await page(f.open, rowAction(panel, branch, "Set Base"))
  assert.match(result.note, /Branch unavailable/)
  assert.deepEqual(f.writes, [])
  assert.deepEqual(f.remote.writes, [])
})

test(
  "a partial update cannot replay or claim success when the second computer fails",
  mac,
  async (t) => {
    const f = await office(t)
    const panel = await f.visit(await f.details(), "All Computers…")
    const apply = rowAction(panel, branch, "Set Base")
    f.remote.reject = true
    const result = await finish(f.open, apply)
    assert.equal(result.ok, false)
    assert.equal(result.reason, "unconfirmed")
    assert.equal((await f.open(line(apply))).ok, false)
    assert.deepEqual(f.local.projects[0].worktreeBase, release)
    assert.equal(f.data.nav.projects[0].worktreeBase, undefined)
    assert.equal(f.writes.length, 1)
    assert.equal(f.remote.writes.length, 1)
  }
)

test("the remote storage card observes and cancels only its own disk move", mac, async (t) => {
  const f = await office(t)
  const panel = await page(f.open, rowAction(await f.initial(), "Upstairs", "Storage…"))
  const request = action(panel, "Move…")
  assert.match(JSON.stringify(panel), /on Upstairs to/)
  assert.equal((await f.open(line({ ...request, confirmed: false }))).ok, false)
  assert.deepEqual(f.remote.writes, [])
  const copy = await page(f.open, request)
  assert.equal(copy.watch_ms, 2000)
  assert.equal(copy.storage_progress, 250)
  assert.equal(copy.back, true)
  f.remote.storage.move.copiedBytes = 250000000
  const progress = await finish(f.open, { watch: copy.token })
  assert.equal(progress.panel.storage_progress, 500)
  assert.match(progress.panel.note, /Upstairs/)
  assert.equal(progress.panel.back, true)
  const stopped = await f.visit(progress.panel, "Cancel Move")
  assert.equal(stopped.storage_progress, undefined)
  assert.equal(stopped.watch_ms, 10000)
  assert.deepEqual(f.remote.writes, [
    { method: "PUT", path: "storage", body: { diskId: volume } },
    { method: "DELETE", path: "storage/move", body: undefined }
  ])
  assert.deepEqual(f.writes, [])
})

test("stale disk identities keep a connected copy from starting", mac, async (t) => {
  const f = await office(t)
  const panel = await page(f.open, rowAction(await f.initial(), "Upstairs", "Storage…"))
  f.remote.storage.disks[1].folder = "/Volumes/Replaced/codevisor"
  const stale = await f.visit(panel, "Move…")
  assert.match(stale.note, /Storage changed/)
  assert.deepEqual(f.remote.writes, [])
})

test(
  "the legacy folder editor resolves tilde on the selected server and verifies reset",
  mac,
  async (t) => {
    const f = await office(t)
    f.remote.storage = undefined
    const panel = await page(f.open, rowAction(await f.initial(), "Upstairs", "Clone Location…"))
    const save = action(panel, "Save")
    assert.match(panel.note, /Upstairs/)
    save.fields[0].value = "~/Studio"
    const current = await page(f.open, save)
    assert.equal(current.fields[0].value, "/Users/fern/Studio")
    const cleared = await f.visit(current, "Reset to Default")
    assert.equal(cleared.fields[0].value, f.remote.folders.defaultBaseFolder)
    assert.deepEqual(f.remote.writes, [
      { method: "PUT", path: cloneLocation, body: { baseFolder: "~/Studio" } },
      { method: "PUT", path: cloneLocation, body: { baseFolder: null } }
    ])
    assert.equal(f.reads.includes("fs/list"), false)
  }
)

test(
  "matching names do not merge unrelated projects, and search includes computer names",
  mac,
  async (t) => {
    const f = await office(t)
    f.local.projects[0].repoKey = "example.com/other/repo"
    const panel = await f.initial()
    assert.equal(panel.groups[0].rows.length, 2)
    const input = action(panel, "Search")
    input.fields[0].value = "Upstairs"
    const filtered = await page(f.open, input)
    assert.equal(filtered.groups[0].rows.length, 1)
    const selected = await f.visit(filtered, "Locations")
    assert.deepEqual(
      selected.groups.map((g) => g.title),
      ["Upstairs"]
    )
    assert.doesNotMatch(JSON.stringify(selected), /All Computers/)
  }
)

test(
  "an existing New Chat uses the freshly verified remote base without needing a reconnect",
  mac,
  async (t) => {
    const draft = await fixture(t)
    const { machine_page: machine } = await draft.join()
    const submit = await prepared(draft.next, machine.key)
    const f = await office(t, draft)
    const panel = await page(f.open, groupAction(await f.details(), "Upstairs", "Branches…"))
    const result = await page(f.open, rowAction(panel, branch, "Set Base"))
    assert.match(result.note, /Saved/)
    const stateAtCreation = []
    const callback = f.data.post
    f.data.post = async (route, body) => {
      if (route === "projects/project/worktree-setups")
        stateAtCreation.push(f.data.nav.projects[0].worktreeBase)
      return callback(route, body)
    }
    const started = await submit(
      "@launch:" +
        JSON.stringify({
          ...choice,
          run_location: "newWorktree",
          text: "Read the draft.",
          effort: "high",
          ticket: machine.launch,
          retry: false,
          files: []
        })
    )
    assert.equal(started.delivery, "accepted")
    assert.deepEqual(stateAtCreation, [release])
    assert.deepEqual(f.writes, [])
  }
)

test(
  "a local project opens its verified locations directly and keeps Back inside the details",
  mac,
  async (t) => {
    const f = await office(t)
    const input = { ...start(tab), project: "site" }
    const details = await page(f.open, input)
    assert.equal(details.title, "Lake Studio")
    assert.equal(details.back, false)
    assert.deepEqual(
      details.groups.map((g) => g.title),
      ["This Mac", "Upstairs"]
    )
    const branches = await page(f.open, groupAction(details, "Upstairs", "Branches…"))
    const back = await page(f.open, { ...start(tab), token: branches.token })
    assert.equal(back.title, details.title)
    assert.equal(back.back, false)
    assert.deepEqual(f.remote.writes, [])
    const other = await finish(f.open, { ...input, project: "project" })
    assert.equal(other.ok, false)
  }
)

test(
  "a connecting user can page through matching names without losing the chosen location",
  mac,
  async (t) => {
    const f = await office(t)
    for (let i = 0; i < 32; i++) {
      const project = sameRepo("group-" + i)
      project.name = "Studio " + (i + 1)
      project.repoKey = "example.com/office/studio-" + i
      project.locations[0].folderPath = "/Users/me/studio-" + i
      f.local.projects.push(project)
    }
    const first = await f.initial()
    assert.equal(first.groups[0].rows.length, 20)
    const second = await f.visit(first, "More")
    const location = await page(f.open, rowAction(second, "Studio 31", "Locations"))
    assert.equal(location.groups[0].rows[0].title, "/Users/me/studio-30")
    const back = await page(f.open, { ...start(tab), token: location.token })
    assert.equal(back.groups[0].rows.length, 13)
    assert.equal(back.back, true)
    assert.deepEqual(f.remote.writes, [])
  }
)
