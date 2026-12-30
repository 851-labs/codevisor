import assert from "node:assert/strict"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { localProfile } from "./local-profile.mjs"
import { localProjects } from "./project-choices.mjs"
import { projectDefaults } from "./project-defaults.mjs"

const empty = { chosen: false, project: "", locations: [] }
const none = { project: "", location: "" }
const worktree = { project: "reef", location: "worktree" }
const directory = { project: "bay", location: "projectDirectory" }
const createdAt = "2026-01-01T00:00:00Z"
const later = "2026-01-02T00:00:00Z"

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-defaults-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, "tmp", "blood", "profile", "project-defaults.json")
  const info = { kind: "local", id: "test-server", machineId: "test-machine" }

  function project(id, git) {
    const folderPath = join(root, id)
    mkdirSync(folderPath)
    const location = {
      id: "place-" + id,
      projectId: id,
      serverId: info.id,
      folderPath,
      createdAt,
      isGitRepository: git
    }
    return { id, name: "Private " + id, origin: "codevisor", createdAt, locations: [location] }
  }

  const reef = project("reef", true)
  reef.repoKey = "git.example/team/reef"
  const bay = project("bay", true)
  bay.defaultRunLocation = "newWorktree"
  const navigation = { projects: [reef, bay, project("notes", false)], eventCursor: 8 }
  const storage = (name) => localProfile(root, name)
  const reads = []

  async function get(route) {
    reads.push(route)
    return structuredClone(navigation)
  }

  function open(options = {}) {
    const projects = localProjects(options.info ?? info, navigation)
    return projectDefaults({ info, navigation, projects, storage, get, ...options })
  }

  return { root, path, info, navigation, reads, open, reef, folder: reef.locations[0] }
}

test("explicit destinations remember their project and survive project-only and No project choices", async (t) => {
  const { open, path, reads, root } = fixture(t)
  const first = open()
  const second = open()
  assert.deepEqual(first.initial, empty)
  assert.equal(existsSync(path), false)

  assert.equal(await first.change(worktree), true)
  const locations = [{ project: "reef", worktree: true }]
  assert.deepEqual(open().initial, { chosen: true, project: "reef", locations })
  assert.equal(await second.change(directory), true)
  locations.push({ project: "bay", worktree: false })
  assert.deepEqual(open().initial, { chosen: true, project: "bay", locations })

  for (const project of ["notes", "reef", ""]) {
    assert.equal(await first.change({ project, location: "" }), true)
    assert.deepEqual(open().initial, { chosen: true, project, locations })
  }
  assert.deepEqual(reads, Array(5).fill("navigation"))
  const disk = readFileSync(path, "utf8")
  for (const value of [
    root,
    "reef",
    "bay",
    "notes",
    "Private",
    "git.example",
    "test-server",
    "test-machine",
    createdAt
  ])
    assert.equal(disk.includes(value), false)

  assert.equal(await first.change({ ...worktree, location: "projectDirectory" }), true)
  locations[0].worktree = false
  assert.deepEqual(open().initial, { chosen: true, project: "reef", locations })
})

test("server and machine isolate choices even for identical registered directories", async (t) => {
  const { open, info, navigation } = fixture(t)
  assert.equal(await open().change(worktree), true)
  const other = { ...info, machineId: "other-machine" }
  assert.deepEqual(open({ info: other }).initial, empty)
  assert.equal(await open({ info: other }).change(none), true)

  const server = { ...info, id: "other-server" }
  for (const row of navigation.projects) row.locations[0].serverId = server.id
  assert.deepEqual(open({ info: server }).initial, empty)
  assert.equal(await open({ info: server }).change(directory), true)
  for (const row of navigation.projects) row.locations[0].serverId = info.id
  assert.deepEqual(open({ info: other }).initial, { ...empty, chosen: true })
  assert.equal(open().initial.project, "reef")
})

test("only exact choices for offered targets can reach navigation", async (t) => {
  const { open, reads, path, info, navigation } = fixture(t)
  const { change } = open()
  for (const choice of [
    null,
    [],
    JSON.stringify(worktree),
    { project: "reef" },
    { location: "" },
    { ...worktree, extra: true },
    { project: 1, location: "" },
    { project: "reef", location: false },
    { ...worktree, location: "newWorktree" },
    { ...worktree, project: "" },
    { ...directory, project: "notes" },
    { ...worktree, project: "REEF" },
    { ...worktree, project: "unknown" }
  ])
    assert.equal(await change(choice), false)

  const [reef] = localProjects(info, navigation)
  for (const projects of [
    [],
    [{ ...reef, unavailable: true }],
    [{ ...reef, git: false }],
    [reef, { ...reef, id: "REEF" }]
  ])
    assert.equal(await open({ projects }).change(worktree), false)
  assert.deepEqual(reads, [])
  assert.equal(existsSync(path), false)
})

test("a failed verification advances the cursor and stale snapshots cannot even clear the choice", async (t) => {
  const { open, navigation, path, info } = fixture(t)
  const { change } = open()
  assert.equal(await change(worktree), true)
  const saved = readFileSync(path, "utf8")
  navigation.eventCursor = 11
  navigation.projects.shift()
  assert.equal(await change(worktree), false)
  for (const cursor of [10, -1, 11.5, undefined, Number.MAX_SAFE_INTEGER + 1]) {
    navigation.eventCursor = cursor
    assert.equal(await change(none), false)
  }
  navigation.eventCursor = 12
  navigation.deleted = []
  assert.equal(await change(none), false)
  delete navigation.deleted
  navigation.serverId = "foreign"
  assert.equal(await change(none), false)
  delete navigation.serverId
  info.machineId = "changed"
  assert.equal(await change(none), false)
  assert.equal(readFileSync(path, "utf8"), saved)
})

test("changed or ambiguous registrations cannot receive or recover another folder's defaults", async (t) => {
  const { open, navigation, path, root } = fixture(t)
  const { change } = open()
  assert.equal(await change(directory), true)
  assert.equal(await change(worktree), true)
  const saved = readFileSync(path, "utf8")
  const original = structuredClone(navigation.projects)
  const moved = join(root, "moved")
  mkdirSync(moved)
  for (const mutate of [
    (row) => {
      row.deletedAt = later
    },
    (row) => {
      row.createdAt = later
    },
    (row) => {
      row.repoKey = "git.example/team/another"
    },
    (row, folder) => {
      folder.createdAt = later
    },
    (row, folder) => {
      folder.id = "new-registration"
    },
    (row, folder) => {
      folder.folderPath = moved
    },
    (row, folder) => {
      folder.isGitRepository = false
    },
    (row, folder) => {
      folder.retiredAt = later
    },
    (row, folder) => {
      folder.deletedAt = later
    },
    (row, folder) => {
      folder.machineId = "foreign"
    },
    (row, folder) => {
      row.locations.push({ ...folder, id: "another" })
    },
    (row) => {
      navigation.projects.push({ ...row, id: "REEF", locations: [] })
    },
    (row, folder) => {
      navigation.projects[2].locations[0].folderPath = folder.folderPath
    },
    (row) => {
      navigation.projects[2].repoKey = row.repoKey
    }
  ]) {
    navigation.projects = structuredClone(original)
    const [row] = navigation.projects
    mutate(row, row.locations[0])
    assert.equal(await change(worktree), false, String(mutate))
    assert.deepEqual(
      open().initial,
      { ...empty, locations: [{ project: "bay", worktree: false }] },
      String(mutate)
    )
  }
  assert.equal(readFileSync(path, "utf8"), saved)
})

test("a replacement at the same path cannot inherit a saved preference", async (t) => {
  const { open, folder, root, reef } = fixture(t)
  const { change } = open()
  assert.equal(await change(worktree), true)
  reef.name = "Renamed"
  assert.equal(open().initial.project, "reef")
  renameSync(folder.folderPath, join(root, "previous"))
  assert.deepEqual(open().initial, empty)
  mkdirSync(folder.folderPath)
  assert.equal(await change({ project: "reef", location: "" }), false)
  assert.deepEqual(open().initial, empty)
})

test("overlapping changes fail closed and a checked read failure releases the next change", async (t) => {
  const { open, navigation } = fixture(t)
  const pending = Promise.withResolvers()
  let next = pending.promise
  const { change } = open({ get: () => next })
  const first = change(worktree)
  assert.equal(await change(none), false)
  pending.reject(new Error("disconnected"))
  assert.equal(await first, false)
  assert.deepEqual(open().initial, empty)
  next = navigation
  assert.equal(await change(none), true)
  assert.deepEqual(open().initial, { ...empty, chosen: true })
})

test("unknown, malformed and oversized profiles are preserved on open and on later writes", async (t) => {
  const { open, path } = fixture(t)
  const { change } = open()
  assert.equal(await change(worktree), true)
  const valid = JSON.parse(readFileSync(path, "utf8"))
  const [scope] = Object.keys(valid.scopes)
  const entry = valid.scopes[scope]
  for (const profile of [
    { ...valid, version: "future" },
    { ...valid, label: "unexpected" },
    { ...valid, scopes: { [scope]: { ...entry, project: "reef" } } },
    { ...valid, scopes: { [scope]: { ...entry, locations: { [entry.project]: "false" } } } },
    { oversized: "x".repeat(64 * 1024) }
  ]) {
    const text = JSON.stringify(profile)
    writeFileSync(path, text)
    assert.deepEqual(open().initial, empty)
    assert.equal(await change(none), false)
    assert.equal(readFileSync(path, "utf8"), text)
  }
})

test("a new location cannot exceed the profile budget or displace existing choices", async (t) => {
  const { open, path } = fixture(t)
  assert.equal(await open().change(none), true)
  const profile = JSON.parse(readFileSync(path, "utf8"))
  const [entry] = Object.values(profile.scopes)
  const remaining = 64 * 1024 - Buffer.byteLength(JSON.stringify(profile)) - 1
  const bytesPerLocation = JSON.stringify({ ["0".repeat(64)]: false }).length - 1
  const count = Math.floor(remaining / bytesPerLocation)
  for (let i = 0; i < count; i++) entry.locations[i.toString(16).padStart(64, "0")] = false

  const saves = []
  const storage = () => () => {
    const copy = structuredClone(profile)
    return { profile: copy, save: () => saves.push(copy) }
  }
  const defaults = open({ storage })
  assert.deepEqual(defaults.initial, { ...empty, chosen: true })
  assert.equal(await defaults.change(worktree), false)
  assert.deepEqual(saves, [])
})

function fail() {
  throw new Error("storage unavailable")
}

test("unavailable storage and save errors return false without exposing exceptions", async (t) => {
  const { open } = fixture(t)
  for (const storage of [fail, () => fail, () => () => ({ profile: {}, save: fail })]) {
    const defaults = open({ storage })
    assert.deepEqual(defaults.initial, empty)
    assert.equal(await defaults.change(worktree), false)
  }
})
