import assert from "node:assert/strict"
import { test } from "node:test"

import { assignProjectGroups, sidebarGrouping, sidebarProperties } from "./sidebar-groups.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = Object.freeze({ kind: "local", id: "server", machineId: "desktop" })
const self = Object.freeze({ id: "server", name: "Studio", online: true, isCurrent: true })
const peer = Object.freeze({ id: "other", name: "Studio", online: false, isCurrent: false })
const grouping = "sidebar.grouping"
const order = "sidebar.projectOrder"

function roster(...machines) {
  return { machines }
}

function preferences(...entries) {
  return { namespace: "client-preferences", entries }
}

function entry(key, value, wallMs = 10, counter = 0, deviceId = "phone") {
  return { key, value, timestamp: { wallMs, counter, deviceId } }
}

test("a saved choice wins and unreadable choices display flat", () => {
  const machines = roster(self, peer)
  for (const value of ["flat", "future", "Project", ["machine"], null]) {
    assert.equal(sidebarGrouping(info, preferences(entry(grouping, value)), machines), "flat")
  }
  assert.equal(sidebarGrouping(info, preferences(entry(grouping, "machine")), null), "machine")
  const selected = { ...entry(grouping, "project", 0), deleted: false }
  assert.equal(sidebarGrouping(info, preferences(selected), machines), "project")
})

test("grouping compares time, counter and device in order and keeps the first tie", () => {
  const winner = entry(grouping, "project", 10, 2, "b")
  const older = [
    entry(grouping, "flat", 9, 3, "c"),
    entry(grouping, "flat", 10, 1, "c"),
    entry(grouping, "flat", 10, 2, "a")
  ]
  for (const other of older) {
    assert.equal(sidebarGrouping(info, preferences(other, winner), null), "project")
    assert.equal(sidebarGrouping(info, preferences(winner, other), null), "project")
  }

  const tie = { ...winner, value: "machine" }
  assert.equal(sidebarGrouping(info, preferences(winner, tie), null), "project")
})

test("a winning deletion restores automatic grouping even when it retains the old value", () => {
  const machines = roster(self, peer)
  const saved = entry(grouping, "flat")
  const deleted = { ...entry(grouping, "flat", 11), deleted: true }
  const restored = entry(grouping, "project", 12)
  assert.equal(sidebarGrouping(info, preferences(deleted, saved), machines), "machine")
  assert.equal(sidebarGrouping(info, preferences(restored, deleted), machines), "project")
})

test("only client preferences with the exact key and valid sync metadata supply a choice", () => {
  const saved = entry(grouping, "project")
  const invalid = [
    { ...saved, timestamp: undefined },
    { ...saved, deleted: "false" },
    { key: grouping, timestamp: saved.timestamp },
    entry(grouping, "project", -1),
    entry(grouping, "project", 1.5),
    entry(grouping, "project", 10, Number.MAX_SAFE_INTEGER + 1),
    entry(grouping, "project", 10, -1),
    entry(grouping, "project", 10, 2, ""),
    entry("sidebar.Grouping", "project"),
    entry(order, ["project"])
  ]
  for (const document of [
    { ...preferences(saved), namespace: "settings" },
    { ...preferences(), entries: saved },
    preferences(null, ...invalid)
  ]) {
    assert.equal(sidebarGrouping(info, document, roster(self, peer)), "machine")
  }
})

test("automatic grouping counts offline and identically named machines but skips sandboxes", () => {
  const ephemeral = { provider: "tart", ownerDeviceId: "owner" }
  const sandbox = { ...peer, id: "box", online: true, ephemeral }
  assert.equal(sidebarGrouping(info, null, roster(self)), "flat")
  assert.equal(sidebarGrouping(info, null, roster(self, sandbox)), "flat")
  assert.equal(sidebarGrouping(info, null, roster(peer, self, sandbox)), "machine")

  const offline = { ...peer, name: "Private name", id: "cloud:old-device" }
  const online = { ...peer, online: true }
  assert.equal(sidebarGrouping(info, preferences(), roster(self, offline)), "machine")
  assert.equal(sidebarGrouping(info, null, roster(self, online)), "machine")
  assert.equal(sidebarGrouping(info, null, roster(online, offline, self)), "machine")
})

test("the sole current machine must be the online, persistent local server", () => {
  const second = { ...peer, id: "second" }
  const ephemeral = { provider: "tart", ownerDeviceId: "owner" }
  for (const machines of [
    null,
    [self, peer],
    { machines: {} },
    roster(peer, second),
    roster({ ...self, id: info.machineId }, peer),
    roster({ ...self, id: "SERVER" }, peer),
    roster({ ...self, isCurrent: false }, peer),
    roster({ ...self, name: "" }, peer, second),
    roster(self, { ...peer, isCurrent: true, online: true }),
    roster({ ...self, online: false }, peer, second),
    roster({ ...self, ephemeral }, peer, second)
  ]) {
    assert.equal(sidebarGrouping(info, null, machines), "flat")
  }
  assert.equal(sidebarGrouping({ ...info, kind: "remote" }, null, roster(self, peer)), "flat")
})

test("any duplicate ID or malformed summary invalidates the entire roster", () => {
  const another = { ...peer, id: "third" }
  for (const extra of [
    null,
    self,
    { ...peer, id: "SERVER" },
    { ...peer, id: "OTHER" },
    { ...peer, id: "bad/id" },
    { ...peer, id: "cloud:" },
    { ...another, name: " " },
    { ...another, name: 42 },
    { ...another, isCurrent: 0 },
    { ...another, online: "false" },
    { ...another, os: [] },
    { ...another, ephemeral: null },
    { ...another, ephemeral: false },
    { ...another, ephemeral: { provider: "tart" } }
  ]) {
    assert.equal(sidebarGrouping(info, null, roster(self, peer, extra)), "flat")
  }
})

const createdAt = "2026-04-13T17:10:00.000Z"
const earlier = "2026-04-13T17:09:00Z"
const repoKey = "git.example/team/reef"
const solo = "eda9d695-d4b3-49da-80a7-f962bbeb4631"

function project(id, name, fields = {}) {
  return { id, name, createdAt, origin: "codevisor", ...fields }
}

function workspace(id, projectId, serverId = info.id) {
  return { id, projectId, serverId, name: id, isArchived: false, createdAt, sidebarPosition: id }
}

function projectRanks(rows) {
  return rows.map((row) => row.project_rank ?? 0)
}

function grouped(navigation, document = null, server = info) {
  const { workspaces } = projectNavigation(server, navigation)
  assignProjectGroups(workspaces, server, navigation, document)
  return workspaces
}

test("linked rows keep their places and take the oldest local title, even if idle", () => {
  const navigation = {
    projects: [
      project("copy", "Copy", { repoKey }),
      project(solo, "Notes"),
      project("fork", "Fork", { repoKey }),
      project("base", "  Reef\nApp  ", { repoKey, createdAt: earlier, repoUrl: "private-url" })
    ],
    workspaces: [workspace("c", "fork"), workspace("b", solo), workspace("a", "copy")]
  }
  const document = preferences(
    entry(order, ["missing", "repo|" + repoKey, solo.toUpperCase(), "repo|" + repoKey]),
    entry("unrelated", "private-data")
  )
  const inputs = structuredClone({ navigation, document })
  const { workspaces: rows } = projectNavigation(info, navigation)
  const originals = rows.slice()
  const before = structuredClone(rows)
  assignProjectGroups(rows, info, navigation, document)

  const reef = rows[0].project_group
  const notes = rows[1].project_group
  for (const id of [reef, notes]) {
    assert.equal(typeof id, "string")
    assert.match(id, /^[a-zA-Z0-9_-]{1,32}$/)
  }
  assert.notEqual(reef, notes)
  const linked = { project_group: reef, project_title: "Reef App", project_rank: 2 }
  assert.deepEqual(rows, [
    { ...before[0], ...linked },
    { ...before[1], project_group: notes, project_title: "Notes", project_rank: 3 },
    { ...before[2], ...linked }
  ])
  for (const [index, row] of originals.entries()) assert.equal(rows[index], row)
  assert.doesNotMatch(JSON.stringify(rows), /git\.example|private-|repo\||eda9d695/i)
  assert.deepEqual({ navigation, document }, inputs)
})

test("creation ties use uppercase project ID order, independent of offsets and input order", () => {
  const projects = [
    project("B", "Second", { repoKey }),
    project("a", "First", { repoKey, createdAt: "2026-04-13T18:10:00+01:00" })
  ]
  const workspaces = [workspace("w", "B")]
  const [first] = grouped({ projects, workspaces })
  const [next] = grouped({ projects: projects.toReversed(), workspaces })
  assert.equal(first.project_title, "First")
  assert.equal(next.project_title, "First")
})

test("scratch workspaces have no project heading and ignore the scratch project’s rank", () => {
  const projects = [
    project("real", "Notes", { repoKey }),
    project(solo, "Notes", { repoKey, isScratch: true }),
    project("plain", "Notes", { repoKey: null })
  ]
  const workspaces = [workspace("a", "real"), workspace("b", solo), workspace("c", "plain")]
  const document = preferences(entry(order, [solo.toUpperCase(), "repo|" + repoKey]))
  const rows = grouped({ projects, workspaces }, document)
  assert.equal(new Set(rows.map((row) => row.project_group)).size, 3)
  assert.deepEqual(
    rows.map((row) => row.project_title),
    ["Notes", undefined, "Notes"]
  )
  assert.deepEqual(projectRanks(rows), [2, 0, 0])
  workspaces.push(workspace("d", solo), workspace("e", solo))
  const ranks = preferences(entry(order, ["no-project:D", "repo|" + repoKey, "no-project:B"]))
  const mixed = grouped({ projects, workspaces }, ranks)
  assert.deepEqual(projectRanks(mixed), [2, 3, 0, 1, 0])
  const loose = mixed.filter((row) => row.no_project)
  assert.deepEqual(
    loose.map(({ id }) => id),
    ["b", "d", "e"]
  )
  const choices = [{ id: solo, name: "Notes" }]
  assignProjectGroups(mixed, info, { projects, workspaces }, null, choices)
  for (const row of loose) {
    assert.equal(row.group_project, undefined)
    assert.equal(row.project_rank, undefined)
  }
})

function identities(server, name, member) {
  const projects = [project(member, name, { repoKey }), project(solo, name)]
  const workspaces = [workspace("a", member, server.id), workspace("b", solo, server.id)]
  const rows = grouped({ projects, workspaces }, null, server)
  return rows.map((row) => row.project_group)
}

test("identities survive renames and member changes, with only solo IDs scoped to a server", () => {
  const [repo, plain] = identities(info, "First", "first")
  assert.notEqual(repo, plain)
  assert.deepEqual(identities(info, "Renamed", "second"), [repo, plain])
  const other = identities({ ...info, id: "second-server" }, "Other", "third")
  assert.equal(other[0], repo)
  assert.notEqual(other[1], plain)
})

test("the full repository key distinguishes same-named projects and repeated workspaces", () => {
  const prefix = "git.example/" + "private/".repeat(40)
  const projects = [
    project("one", "Reef", { repoKey: prefix + "one" }),
    project("two", "Reef", { repoKey: prefix + "two" })
  ]
  const workspaces = [workspace("a", "one"), workspace("b", "two"), workspace("c", "one")]
  const document = preferences(entry(order, ["repo|" + prefix + "two"]))
  const rows = grouped({ projects, workspaces }, document)
  assert.equal(rows[0].project_group, rows[2].project_group)
  assert.notEqual(rows[0].project_group, rows[1].project_group)
  assert.deepEqual(projectRanks(rows), [0, 1, 0])
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})

test("only the latest live string list ranks groups, using Swift's exact order keys", () => {
  const navigation = {
    projects: [project("copy", "Copy", { repoKey }), project(solo, "Notes")],
    workspaces: [workspace("a", "copy"), workspace("b", solo)]
  }
  const saved = entry(order, ["repo|" + repoKey, solo.toUpperCase()])
  const newer = entry(order, [solo.toUpperCase()], 10, 1)
  const wrongKeys = [repoKey, "COPY", solo, "project|server|" + solo.toUpperCase()]
  const documents = [
    null,
    preferences(entry(order, wrongKeys)),
    preferences(entry(order, ["repo|" + repoKey, null])),
    preferences(entry(order, "repo|" + repoKey)),
    preferences({ ...saved, timestamp: null }),
    preferences({ ...newer, deleted: true }, saved),
    { ...preferences(saved), namespace: "settings" }
  ]
  for (const document of documents) {
    const rows = grouped(navigation, document)
    assert.deepEqual(projectRanks(rows), [0, 0])
    assert.deepEqual(
      rows.map((row) => row.project_title),
      ["Copy", "Notes"]
    )
  }

  const rows = grouped(navigation, preferences(newer, saved, entry(grouping, "flat", 20)))
  assert.deepEqual(projectRanks(rows), [0, 1])
})

function fixture() {
  const location = { id: "place", serverId: info.id, projectId: "base", folderPath: "/reef" }
  const base = project("base", "Reef", { repoKey, locations: [location], createdAt: earlier })
  const copy = project("copy", "Copy", { repoKey, serverId: info.id })
  const first = workspace("first", base.id)
  const navigation = { projects: [base, copy], workspaces: [first, workspace("second", copy.id)] }
  const { workspaces: rows } = projectNavigation(info, navigation)
  return { navigation, rows, base, location, first }
}

test("ambiguous or ineligible projects cannot supply a group or its oldest title", () => {
  for (const change of [
    ({ navigation }) => navigation.projects.push(project("BASE", "Alias")),
    ({ navigation }) => navigation.projects.push(project("base", "Other", { serverId: "remote" })),
    ({ base }) => (base.serverId = info.machineId),
    ({ location }) => (location.serverId = "remote"),
    ({ location }) => (location.projectId = "BASE"),
    ({ base, location }) => base.locations.push({ ...location, id: "new", serverId: "SERVER" }),
    ({ location }) => (location.retiredAt = createdAt),
    ({ base }) => (base.locations = {}),
    ({ base }) => (base.isBot = true),
    ({ base }) => (base.isScratch = "false"),
    ({ base }) => (base.deletedAt = createdAt),
    ({ base }) => (base.isArchived = true),
    ({ base }) => (base.isCloning = true),
    ({ base }) => (base.createdAt = "2026-02-30T00:00:00Z"),
    ({ base }) => (base.createdAt = undefined),
    ({ base }) => (base.name = " \n "),
    ({ base }) => (base.name = repoKey),
    ({ base }) => (base.name = "token=private"),
    ({ base }) => (base.name = "Copy " + solo),
    ({ base }) => (base.repoKey = "https://private.example/repo"),
    ({ base }) => (base.repoKey = {})
  ]) {
    const sample = fixture()
    change(sample)
    const { navigation, rows } = sample
    const before = structuredClone(rows[0])
    assignProjectGroups(rows, info, navigation, null)
    assert.deepEqual(rows[0], before)
    assert.equal(rows[1].project_title, "Copy")
  }
})

test("a location ID, server project or local folder with competing claims is ambiguous", () => {
  const other = { id: "another", serverId: info.id, projectId: "other", folderPath: "/other" }
  for (const conflict of [{ id: "PLACE" }, { projectId: "base" }, { folderPath: "/reef" }]) {
    const { navigation, rows } = fixture()
    const locations = [{ ...other, ...conflict }]
    navigation.projects.push(project("other", "Other", { locations }))
    const before = structuredClone(rows[0])
    assignProjectGroups(rows, info, navigation, null)
    assert.deepEqual(rows[0], before)
    assert.equal(rows[1].project_title, "Copy")
  }
})

test("duplicate, archived, stale and foreign workspaces leave the supplied rows untouched", () => {
  for (const change of [
    ({ navigation, first }) => navigation.workspaces.push({ ...first, id: "FIRST" }),
    ({ navigation, first }) => navigation.workspaces.push({ ...first, serverId: "remote" }),
    ({ first }) => (first.serverId = info.machineId),
    ({ first }) => (first.projectId = "BASE"),
    ({ first }) => (first.projectId = "missing"),
    ({ first }) => (first.isArchived = true),
    ({ first }) => (first.archivedAt = createdAt),
    ({ first }) => (first.createdAt = "not a date"),
    ({ rows }) => (rows[0].archived = true),
    ({ rows }) => (rows[0].project = "Stale"),
    ({ rows }) => rows.push({ ...rows[0], id: "FIRST" })
  ]) {
    const sample = fixture()
    change(sample)
    const { navigation, rows } = sample
    const before = structuredClone(rows)
    assignProjectGroups(rows, info, navigation, null)
    assert.deepEqual(rows[0], before[0])
    assert.equal(rows[1].project_title, "Reef")
    if (rows.length > 2) assert.deepEqual(rows[2], before[2])
  }
})

test("invalid server identities and incomplete navigation snapshots have no effect", () => {
  const { rows, navigation } = fixture()
  const before = structuredClone(rows)
  for (const server of [null, { ...info, machineId: "bad/id" }, { ...info, kind: "remote" }]) {
    assignProjectGroups(rows, server, navigation, null)
    assert.deepEqual(rows, before)
  }
  for (const patch of [
    { deleted: [] },
    { projects: null },
    { workspaces: {} },
    { serverId: info.machineId },
    { machineId: info.id },
    { eventCursor: -1 }
  ]) {
    assignProjectGroups(rows, info, { ...navigation, ...patch }, null)
    assert.deepEqual(rows, before)
  }
})

test("a project heading can start a draft only with a unique verified local picker choice", () => {
  const navigation = {
    projects: [
      project("base", "Reef", { repoKey, createdAt: earlier }),
      project("fork", "Copy", { repoKey }),
      project("other", "Reef")
    ],
    workspaces: [workspace("c", "fork")]
  }
  const base = { id: "base", name: "Reef" }
  const projected = (choices) => {
    const { workspaces } = projectNavigation(info, navigation)
    assignProjectGroups(workspaces, info, navigation, null, choices)
    return workspaces[0].group_project
  }
  assert.equal(projected([base]), "base")
  assert.equal(projected([{ id: "other", name: "Reef" }]), undefined)
  assert.equal(projected([{ ...base, name: "Renamed" }]), undefined)
  assert.equal(projected([base, { id: "fork", name: "Copy" }]), undefined)
  assert.equal(projected([base, base]), undefined)
  assert.equal(projected([{ ...base, unavailable: true }]), undefined)
  assert.equal(projected([]), undefined)
})

test("sidebar properties inherit the Swift defaults for absent and malformed preferences", () => {
  const expected = {
    pr: true,
    machine: true,
    status: true,
    project: true,
    branch: false,
    handle: true
  }
  for (const payload of [
    undefined,
    {},
    preferences(),
    preferences(
      entry("sidebar.rowDetails", ["status", null]),
      entry("sidebar.rowDetail.branch", "true")
    )
  ]) {
    assert.deepEqual(sidebarProperties(payload), expected)
  }
  assert.deepEqual(sidebarProperties(preferences(entry("sidebar.rowDetails", []))), {
    pr: false,
    machine: false,
    status: false,
    project: false,
    branch: false,
    handle: false
  })
})

test("each sidebar property honors its newest override, including false and deletion", () => {
  const legacy = entry("sidebar.rowDetails", [
    "pullRequest",
    "machine",
    "worktree",
    "branch",
    "unrelated"
  ])
  const details = (...items) => sidebarProperties(preferences(legacy, ...items))
  assert.deepEqual(details(), {
    pr: true,
    machine: true,
    status: false,
    project: false,
    branch: true,
    handle: true
  })
  assert.equal(details(entry("sidebar.rowDetail.worktree", false)).handle, false)
  assert.deepEqual(
    details(
      entry("sidebar.rowDetail.worktree", false),
      entry("sidebar.rowDetail.handle", true),
      entry("sidebar.rowDetail.branch", false),
      entry("sidebar.rowDetail.pullRequest", false),
      entry("sidebar.rowDetail.project", true),
      entry("sidebar.rowDetail.status", true),
      entry("sidebar.rowDetail.machine", false),
      { ...entry("sidebar.rowDetail.machine", null, 11), deleted: true }
    ),
    { pr: false, machine: true, status: true, project: true, branch: false, handle: true }
  )
})
