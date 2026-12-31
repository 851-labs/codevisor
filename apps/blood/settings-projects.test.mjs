import assert from "node:assert/strict"
import { test } from "node:test"

import { localProjects } from "./project-choices.mjs"
import { safeProjectPath } from "./settings-projects.mjs"
import { worktreeProjects } from "./worktree-projects.mjs"

const repoKey = "git.example/team/site"
const createdAt = "2026-02-01T00:00:00Z"
const later = "2026-02-02T00:00:00Z"

function project(id, fields = {}, location = {}) {
  const folder = {
    id: "place-" + id,
    projectId: id,
    serverId: "server",
    folderPath: "/work/" + id,
    createdAt,
    ...location
  }
  return { id, name: id, createdAt, origin: "codevisor", locations: [folder], ...fields }
}

function snapshot(projects) {
  return { eventCursor: 10, projects, sessions: [], workspaces: [], checkouts: [], panes: [] }
}

function fixture(navigation, { frame, live, choices } = {}) {
  const info = { kind: "local", id: "server", machineId: "machine" }
  const view = { projects: choices ?? localProjects(info, navigation) }
  const calls = []
  const state = { info, view, calls, fresh: structuredClone(navigation) }
  const client = worktreeProjects({
    info,
    navigation,
    view,
    frame,
    get(...args) {
      calls.push(["get", ...args])
      if (state.fresh instanceof Error) throw state.fresh
      return state.fresh
    },
    post: live ? (...args) => calls.push(["post", ...args]) : undefined
  })
  state.inspect = client.inspectProjects
  state.client = client
  return state
}

test("an explicit read returns local registrations sorted by name then ID", async () => {
  const primary = project(
    "Primary",
    { name: "App 10", repoKey, repoUrl: "https://user:password@git.example/team/site.git" },
    { folderPath: "/work/Main app 🪴", isGitRepository: true }
  )
  primary.locations.unshift({
    ...primary.locations[0],
    id: "away",
    serverId: "other",
    folderPath: "/remote/primary"
  })
  const mirror = project("copy", {
    createdAt: later,
    repoKey,
    origin: "imported",
    worktreeBase: { remote: "mirror", branch: "other" }
  })
  const navigation = snapshot([
    mirror,
    project("z", { name: "APP 2", repoUrl: "https://git.example/team/other" }),
    project("a", { name: "App 2", defaultRunLocation: "newWorktree" }),
    project("foreign", { repoKey }, { serverId: "other" }),
    project("bot", { repoKey, isBot: true }),
    project("inactive", { repoKey, origin: "imported" }),
    primary
  ])
  navigation.sessions.push({ id: "local-chat", projectId: "copy", serverId: "server" })
  navigation.checkouts.push({
    id: "worktree",
    serverId: "server",
    projectId: "Primary",
    path: "/work/linked"
  })
  const f = fixture(navigation)
  const before = structuredClone(f.view)
  assert.deepEqual(f.calls, [])
  assert.doesNotMatch(JSON.stringify(before), /\/work\/|\/remote\/|git\.example|password|mirror/)

  const current = f.fresh.projects.find((row) => row.id === primary.id)
  current.worktreeBase = { remote: "upstream", branch: "release/next" }
  f.fresh.projects.reverse()
  f.fresh.projects.push(project("new", { name: "App 1" }))
  f.fresh.eventCursor++
  assert.deepEqual(await f.inspect(), [
    { id: "a", repository: "", locations: ["/work/a"], base_branch: "" },
    { id: "z", repository: "", locations: ["/work/z"], base_branch: "" },
    {
      id: "Primary",
      repository: repoKey,
      locations: ["/work/Main app 🪴", "/work/copy"],
      base_branch: "upstream/release/next"
    }
  ])
  assert.deepEqual(f.calls, [["get", "navigation"]])
  assert.deepEqual(f.view, before)
})

test("frames have no inspector and live inspection never submits or caches a request", async () => {
  const navigation = snapshot([project("site", { repoKey })])
  for (const frame of [{}, { settings: true }, { projects: true }]) {
    const f = fixture(navigation, { frame })
    assert.equal(f.inspect, undefined)
    assert.deepEqual(f.calls, [])
    assert.doesNotMatch(JSON.stringify(f.view), /\/work\/|git\.example/)
  }

  const f = fixture(navigation, { live: true })
  const first = await f.inspect()
  first[0].locations.length = 0
  assert.deepEqual(await f.inspect(), [
    { id: "site", repository: repoKey, locations: ["/work/site"], base_branch: "" }
  ])
  assert.deepEqual(f.calls, [
    ["get", "navigation"],
    ["get", "navigation"]
  ])
})

test("a changed registration invalidates its group, preserving same-name peers", async () => {
  const navigation = snapshot([
    project("first", { repoKey, name: "Site" }),
    project("second", { repoKey, createdAt: later }),
    project("other", { name: "Site" })
  ])
  const f = fixture(navigation)
  const other = { id: "other", repository: "", locations: ["/work/other"], base_branch: "" }
  const changes = [
    ["raw name", { name: " Site " }],
    ["project time", { createdAt: "2026-02-01T00:00:00.000Z" }],
    ["project origin", { origin: "herdman" }],
    ["project machine", { machineId: "elsewhere" }],
    ["location ID", {}, { id: "PLACE-first" }],
    ["location time", {}, { createdAt: later }],
    ["location machine", {}, { machineId: "elsewhere" }],
    ["location server", {}, { serverId: "other" }],
    ["location path", {}, { folderPath: "/work/replacement" }]
  ]
  for (const [reason, fields, location] of changes) {
    f.fresh = structuredClone(navigation)
    const [primary] = f.fresh.projects
    Object.assign(primary, fields)
    Object.assign(primary.locations[0], location)
    assert.deepEqual(await f.inspect(), [other], reason)
  }

  for (const change of [
    (rows) => Object.assign(rows[1].locations[0], { id: "substitute" }),
    (rows) => Object.assign(rows[1].locations[0], { folderPath: "/work/other-copy" }),
    (rows) => Object.assign(rows[1], { createdAt: "2026-02-03T00:00:00Z" }),
    (rows) => Object.assign(rows[1], { name: "Renamed" }),
    (rows) => rows.splice(1, 1, project("replacement", { createdAt: later, repoKey })),
    (rows) => rows.splice(1, 1),
    (rows) => rows.push(project("third", { repoKey, createdAt: later })),
    (rows) => rows.push(project("SECOND", { isBot: true })),
    (rows) => {
      rows[0].repoKey = "git.example/team/replacement"
      rows[1].repoKey = "git.example/team/replacement"
    }
  ]) {
    f.fresh = structuredClone(navigation)
    change(f.fresh.projects)
    assert.deepEqual(await f.inspect(), [other])
  }
})

test("identity is pinned at installation and requires the matching installed choice", async () => {
  const navigation = snapshot([project("site"), project("another")])
  const choices = [
    { id: "site", name: "Different", git: false, locations: 1, worktree: false },
    { id: "another", name: "another", git: false, locations: 1, worktree: false }
  ]
  const f = fixture(navigation, { choices })
  assert.deepEqual(await f.inspect(), [
    { id: "another", repository: "", locations: ["/work/another"], base_branch: "" }
  ])
  navigation.projects[1].locations[0].folderPath = "/work/reused"
  f.fresh = navigation
  assert.deepEqual(await f.inspect(), [])
})

test("stale cursors, foreign snapshots and failed reads reveal no private data", async () => {
  const navigation = snapshot([project("site")])
  const f = fixture(navigation)
  f.fresh.eventCursor = 15
  assert.equal((await f.inspect()).length, 1)
  for (const eventCursor of [14, -1, 15.5, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    f.fresh = { ...navigation, eventCursor }
    await assert.rejects(f.inspect())
  }
  for (const patch of [{ serverId: "SERVER" }, { machineId: "other" }]) {
    f.fresh = { ...navigation, eventCursor: 15, ...patch }
    await assert.rejects(f.inspect())
  }
  f.fresh = new Error("private /work/site")
  await assert.rejects(f.inspect(), { message: "Could not verify project settings" })
  f.fresh = { ...navigation, eventCursor: 16 }
  f.info.machineId = "changed"
  await assert.rejects(f.inspect())
})

test("a newer request rules out a late result from an older cursor", async () => {
  const navigation = snapshot([project("site")])
  const f = fixture(navigation)
  const first = Promise.withResolvers()
  f.fresh = first.promise
  const rejected = assert.rejects(f.inspect())

  f.fresh = { ...navigation, eventCursor: 12 }
  assert.deepEqual(await f.inspect(), [
    { id: "site", repository: "", locations: ["/work/site"], base_branch: "" }
  ])
  first.resolve({ ...navigation, eventCursor: 11 })
  await rejected
})

test("unsafe bases never fall back to URLs or another member's branch", async () => {
  const base = { remote: "origin", branch: "main" }
  const invalid = [
    { remote: "https://user:password@git.example", branch: "main" },
    { remote: "origin", branch: "topic/../main" },
    { remote: "origin", branch: "feature//main" },
    { remote: "origin", branch: "feature.lock" },
    { remote: "origin", branch: "topic\nmain" },
    { remote: "origin", branch: "topic/ghp_private" },
    { remote: "origin", branch: "界".repeat(200) },
    { remote: "origin", branch: ["main"] },
    { remote: "", branch: "main" },
    null
  ]
  const navigation = snapshot([
    project("primary", { repoKey, repoUrl: "ssh://git@git.example/team/site" }),
    project("other", { repoKey, createdAt: later, worktreeBase: base }),
    project("secret", { repoKey, createdAt: later }, { folderPath: "/work/api_key=private" })
  ])
  const f = fixture(navigation)
  for (const worktreeBase of invalid) {
    f.fresh.projects[0].worktreeBase = worktreeBase
    assert.deepEqual(await f.inspect(), [
      {
        id: "primary",
        repository: repoKey,
        locations: ["/work/primary", "/work/other"],
        base_branch: ""
      }
    ])
  }
})

test("credentials and malformed text cannot pass through keys, paths or IDs", async () => {
  const navigation = snapshot([
    project("a", { repoKey: "git.example/github_pat_private/repo" }),
    project("b", { repoKey: "git.example/" + "界".repeat(200) }),
    project("c", {}, { folderPath: "/work/user:password@host" }),
    project("d", {}, { folderPath: "/work/\u202eprivate" }),
    project("e", {}, { folderPath: "/work/Bearer synthetic" }),
    project("f", {}, { folderPath: "/work/backup\\private" }),
    project("g", {}, { folderPath: "/work/" + "界".repeat(1500) }),
    project("ghp_synthetic", { name: "Sensitive ID" }),
    project("url", { repoKey: "https://git.example/team/site.git" }),
    project("relative", {}, { folderPath: "../elsewhere" })
  ])
  const f = fixture(navigation)
  assert.deepEqual(await f.inspect(), [
    { id: "a", repository: "", locations: ["/work/a"], base_branch: "" },
    { id: "b", repository: "", locations: ["/work/b"], base_branch: "" },
    { id: "c", repository: "", locations: [], base_branch: "" },
    { id: "d", repository: "", locations: [], base_branch: "" },
    { id: "e", repository: "", locations: [], base_branch: "" },
    { id: "f", repository: "", locations: [], base_branch: "" },
    { id: "g", repository: "", locations: [], base_branch: "" }
  ])
})

test("a settings base folder must already be a safe absolute POSIX directory", () => {
  assert.equal(safeProjectPath("/Users/dev/Work Projects/東京"), true)
  const prefix = "/" + ("x".repeat(200) + "/").repeat(20)
  const limit = prefix + "界".repeat(25)
  assert.equal(safeProjectPath(limit), true)
  assert.equal(safeProjectPath(limit + "x"), false)
  for (const path of [
    null,
    ["/work"],
    "",
    "work",
    "~/work",
    "C:\\work",
    "file:///work",
    "/",
    "//host/work",
    "/work/",
    "/work//repo",
    "/work/./repo",
    "/work/../repo",
    "/work/ ",
    "/work/line\nbreak",
    "/work/\ud800",
    "/work/sk_live_private",
    "/work/token=private"
  ]) {
    assert.equal(safeProjectPath(path), false)
  }
})

test("all groups keep their primary and extra locations across large UTF-8 replies", async () => {
  const directory = ("界".repeat(60) + "/").repeat(6)
  const projects = []
  for (let group = 0; group < 129; group++) {
    const name = "App " + group
    const key = "git.example/team/" + group
    const count = group === 0 ? 129 : 7
    for (let member = 0; member < count; member++) {
      const id = "p" + group + "-" + member
      const folderPath = "/work/" + directory + id
      projects.push(project(id, { name, repoKey: key }, { folderPath }))
    }
  }
  const f = fixture(snapshot(projects))
  const rows = await f.inspect()
  assert.equal(rows.length, 129)
  assert.equal(rows[0].locations.length, 129)
  assert.equal(rows.at(-1).id, "p128-0")
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) > 1024 * 1024)
  for (const row of rows) assert.equal(row.locations[0], "/work/" + directory + row.id)
})

test("new projects appear independently of renames and checkout changes", () => {
  const { client, fresh, view } = fixture(snapshot([project("A"), project("B")]), { live: true })
  fresh.projects[0].name = "Alpha"
  fresh.projects[1].locations[0].folderPath = "/different"
  fresh.projects.push(project("C"))
  fresh.eventCursor++
  const update = client.discover(fresh)
  assert.ok(update)
  assert.equal(client.folders.get("B").path, "/work/B")
  assert.equal(client.folders.get("C"), undefined)
  assert.equal(update.page.selected, "")
  update.install()
  assert.equal(client.folders.get("A").name, "Alpha")
  assert.equal(client.folders.get("B"), undefined)
  assert.equal(client.folders.get("C").path, "/work/C")
  assert.equal(view.projects.find((p) => p.id === "A").name, "Alpha")
  assert.equal(view.projects.find((p) => p.id === "B").unavailable, true)
  assert.equal(client.discover(fresh), undefined)
  fresh.projects.push(project("D"))
  fresh.eventCursor++
  client.discover(fresh).install()
  assert.equal(client.folders.get("B"), undefined)
  assert.equal(client.folders.get("D").path, "/work/D")
})

const nextBase = { remote: "upstream", branch: "v2" }

function branchFixture() {
  const old = { remote: "origin", branch: "main" }
  const app = project("app", { repoKey, worktreeBase: old }, { isGitRepository: true })
  const f = fixture(snapshot([app]), { live: true })
  f.fresh.projects[0].worktreeBase = nextBase
  f.fresh.eventCursor++
  return f
}

test("a confirmed base change advances only future launches and survives subsequent sidebar updates", async () => {
  const { client, fresh } = branchFixture()
  const before = client.folders.get("app")
  await client.updateBase("app", nextBase, () => {
    assert.throws(() => client.discover(fresh), /Updating project/)
    assert.equal(client.folders.get("app"), before)
    return fresh
  })
  assert.equal(before.repository.branch, "main")
  assert.deepEqual(client.folders.get("app"), {
    ...before,
    repository: { key: repoKey, ...nextBase }
  })
  assert.equal(client.discover(fresh), undefined)
  fresh.projects.push(project("another"))
  fresh.eventCursor++
  client.discover(fresh).install()
  assert.equal(client.folders.get("app").repository.branch, "v2")
})

test("an external or unconfirmed branch change cannot rebind the launch folder", async () => {
  for (const change of ["external", "lost", "location", "repository", "branch", "old cursor"]) {
    const { client, fresh } = branchFixture()
    const before = client.folders.get("app")
    const p = fresh.projects[0]
    if (change === "location") p.locations[0].id = "replaced"
    if (change === "repository") p.repoKey = "git.example/team/other"
    if (change === "branch") p.worktreeBase = { ...nextBase, branch: "wrong" }
    if (change === "old cursor") fresh.eventCursor = 1
    if (change !== "external")
      await assert.rejects(
        client.updateBase("app", nextBase, () => {
          if (change === "lost") throw new Error("Lost response")
          return fresh
        })
      )
    assert.equal(client.folders.get("app"), before)
    fresh.eventCursor = 12
    client.discover(fresh).install()
    assert.equal(client.folders.get("app"), undefined)
  }
})
