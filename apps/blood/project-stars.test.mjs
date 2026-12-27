import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { projectStars } from "./project-stars.mjs"

const repoKey = "git.example.test/studio/reef"
const reef = "a0b1c2d3-1234-4567-89ab-0123456789ab"
const notes = "ef012345-abcd-4321-9876-ffeeddccbbaa"
const reefGroup = "repo|git.example.test/studio/reef"
const notesGroup = "project|local|EF012345-ABCD-4321-9876-FFEEDDCCBBAA"
const createdAt = "2026-04-13T17:10:00.000Z"
const later = "2026-04-13T17:11:00.000Z"
const rejected = { route: "@project-star", ok: false }

function project(id, name, key) {
  const location = {
    id: "place-" + id,
    projectId: id,
    serverId: "local",
    createdAt,
    folderPath: "/private/checkouts/" + id
  }
  return { id, name, origin: "codevisor", repoKey: key, createdAt, locations: [location] }
}

function caseAlias(id) {
  const alias = project(id.toUpperCase(), "Alias")
  alias.locations[0].id = "other-place"
  alias.locations[0].folderPath = "/private/other"
  return alias
}

function favorites(...value) {
  return {
    namespace: "client-preferences",
    entries: [{ key: "composer.favoriteProjects", value }]
  }
}

function request(id, favorite) {
  return "@project-star:" + JSON.stringify({ id, favorite })
}

function fixture(t, preferences = favorites()) {
  const repo = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-project-stars-")))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const path = join(repo, "tmp", "blood", "profile", "project-stars.json")
  const info = { id: "local", machineId: "desktop" }
  const projects = [
    project(reef, "Reef", repoKey),
    project(notes, "Notes"),
    project("extra", "Extra"),
    project("hidden", "Hidden", "git.example.test/studio/hidden")
  ]
  const navigation = { projects, eventCursor: 20 }
  const rows = projects.slice(0, 3).map(({ id, name }) => ({ id, name }))
  const reads = []

  function get(...args) {
    reads.push(args)
    return structuredClone(navigation)
  }

  function open(options = {}) {
    const view = { projects: structuredClone(rows) }
    const { change } = projectStars({ repo, info, navigation, view, preferences, get, ...options })
    return { view, change }
  }

  function seed(text) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }

  return { open, repo, path, info, navigation, projects, rows, reads, seed }
}

test("Swift favorites keep their first positions and resolve only to projected IDs", async (t) => {
  const preferences = favorites(
    "project|other|EF012345-ABCD-4321-9876-FFEEDDCCBBAA",
    "repo|git.example.test/studio/hidden",
    notesGroup,
    null,
    "no-project",
    reefGroup,
    notesGroup,
    "no-project"
  )
  const { open, rows, projects, reads, repo } = fixture(t, preferences)
  projects.unshift(project("copy", "Copy", repoKey), project("fork", "Fork", repoKey))
  const before = structuredClone({ projects, preferences })
  const { view, change } = open()
  assert.deepEqual(view, {
    projects: rows,
    project_stars: [notes, "", reef],
    can_star_projects: true
  })
  assert.deepEqual(await change(request("copy", true)), rejected)
  assert.deepEqual(await change(request("hidden", true)), rejected)
  assert.deepEqual(reads, [])
  assert.deepEqual(readdirSync(repo), [])

  assert.deepEqual(await change(request(reef, false)), {
    route: "@project-star",
    ok: true,
    key: reef,
    enabled: false,
    project_stars: [notes, ""]
  })
  assert.deepEqual(reads, [["navigation"]])
  assert.deepEqual({ projects, preferences }, before)
  assert.deepEqual(view.project_stars, [notes, "", reef])
})

test("foreign, noncanonical, deleted and ambiguous preferences supply no favorites", (t) => {
  const { open } = fixture(t)
  const valid = favorites(notesGroup)
  const [entry] = valid.entries
  for (const preferences of [
    null,
    { ...valid, namespace: "other" },
    { ...valid, entries: [entry, entry] },
    { ...valid, entries: [{ ...entry, deleted: true }] },
    { ...valid, entries: [{ ...entry, value: notesGroup }] },
    favorites("project|desktop|" + notes.toUpperCase(), "project|local|" + notes),
    favorites("project|local|" + reef.toUpperCase(), "project|local|EXTRA", notes, "")
  ]) {
    assert.deepEqual(open({ preferences }).view.project_stars, [])
  }
})

test("local removals survive relaunch and re-added stars append only once", async (t) => {
  const { open, path, repo } = fixture(t, favorites(reefGroup, "no-project", notesGroup))
  const { change } = open()
  const add = (id) => change(request(id, true))
  const remove = (id) => change(request(id, false))
  assert.deepEqual((await add(reef)).project_stars, [reef, "", notes])
  assert.deepEqual(readdirSync(repo), [])
  assert.deepEqual((await remove(reef)).project_stars, ["", notes])
  assert.deepEqual((await add("extra")).project_stars, ["", notes, "extra"])
  assert.deepEqual((await add(reef)).project_stars, ["", notes, "extra", reef])
  assert.deepEqual((await add("extra")).project_stars, ["", notes, "extra", reef])
  assert.deepEqual((await remove("")).project_stars, [notes, "extra", reef])

  const frame = open({ get: undefined })
  assert.deepEqual(frame.view.project_stars, [notes, "extra", reef])
  assert.ok(!frame.view.can_star_projects)
  assert.deepEqual(await frame.change(request("", true)), rejected)
  assert.deepEqual(open().view.project_stars, [notes, "extra", reef])
  assert.deepEqual(await add(""), {
    route: "@project-star",
    ok: true,
    key: "",
    enabled: true,
    project_stars: [notes, "extra", reef, ""]
  })
  assert.deepEqual(open({ preferences: null }).view.project_stars, ["extra", reef, ""])
  const saved = readFileSync(path, "utf8")
  assert.doesNotMatch(saved, /private|git\.example|desktop|local|extra|no-project/)
  assert.ok(!saved.includes(reef))
})

test("overrides stay with the original machine, server and registration", async (t) => {
  const { open, info, navigation, projects } = fixture(t)
  const { change } = open()
  assert.deepEqual((await change(request(reef, true))).project_stars, [reef])
  assert.deepEqual((await change(request("", true))).project_stars, [reef, ""])
  const another = open({ info: { ...info, machineId: "laptop" } })
  assert.deepEqual(another.view.project_stars, [])

  const other = structuredClone(navigation)
  other.projects[0].locations[0].serverId = "other"
  const server = open({ info: { ...info, id: "other" }, navigation: other })
  assert.deepEqual(server.view.project_stars, [])
  projects[0].locations[0].createdAt = later
  assert.deepEqual(open().view.project_stars, [""])
  projects[0].locations[0].createdAt = createdAt
  assert.deepEqual(open().view.project_stars, [reef, ""])
})

test("ambiguous or unavailable choices cannot be starred", async (t) => {
  const { open, projects, rows, reads } = fixture(t, favorites(reefGroup, notesGroup))
  rows.push({ id: "copy", name: "Copy" })
  projects.push(project("copy", "Copy", repoKey), caseAlias(notes))
  rows[2].unavailable = true
  const { view, change } = open()
  assert.deepEqual(view.project_stars, [])
  for (const id of [reef, "copy", notes, "extra"]) {
    assert.deepEqual(await change(request(id, true)), rejected)
  }
  assert.deepEqual(reads, [])
})

test("only exact requests for an offered ID can trigger a navigation read", async (t) => {
  const { open, reads } = fixture(t)
  const { change } = open()
  for (const raw of [
    null,
    {},
    "@project-star:",
    "@project-star:null",
    "@pin:" + JSON.stringify({ id: "extra", favorite: true }),
    '@project-star:{"id":"hidden","id":"extra","favorite":true}',
    '@project-star:{"id":"extra","favorite":false,"favorite":true}',
    '@project-star:{"id":"extra","favorite":true,"key":"hidden"}',
    '@project-star:{"favorite":true,"id":"extra"}',
    request("extra", true) + " ",
    request("extra", "false"),
    request("extra", 1),
    request(null, false),
    request("EXTRA", true),
    request(reefGroup, true),
    request("no-project", true)
  ]) {
    assert.deepEqual(await change(raw), rejected)
  }
  assert.deepEqual(reads, [])
})

test("a fresh listing cannot substitute the project, its group or its local folder", async (t) => {
  const { open, navigation, repo } = fixture(t)
  let listing
  const { change } = open({ get: () => listing })
  const patches = [
    { createdAt: later },
    { repoKey: "git.example.test/another" },
    { isBot: true },
    { isScratch: true },
    { isArchived: true },
    { serverId: "elsewhere" },
    { locations: [] }
  ]
  const [original] = navigation.projects
  const [location] = original.locations
  for (const patch of [
    { id: "replacement" },
    { projectId: notes },
    { serverId: "elsewhere" },
    { createdAt: later },
    { folderPath: "/private/other" }
  ]) {
    patches.push({ locations: [{ ...location, ...patch }] })
  }
  const second = { ...location, id: "another", serverId: "LOCAL", folderPath: "/private/copy" }
  patches.push({ locations: [location, second] })
  for (const patch of patches) {
    listing = { ...navigation, projects: [{ ...original, ...patch }] }
    assert.deepEqual(await change(request(reef, true)), rejected)
  }
  listing = { ...navigation, projects: [original, caseAlias(reef)] }
  assert.deepEqual(await change(request(reef, true)), rejected)
  listing = structuredClone(navigation)
  listing.projects[1].locations[0].id = location.id.toUpperCase()
  assert.deepEqual(await change(request(reef, true)), rejected)
  listing = structuredClone(navigation)
  listing.projects[1].locations[0].folderPath = location.folderPath
  assert.deepEqual(await change(request(reef, true)), rejected)
  listing = { ...navigation, projects: [] }
  assert.deepEqual(await change(request(reef, true)), rejected)
  assert.deepEqual(readdirSync(repo), [])

  listing = { ...navigation, projects: [original] }
  assert.deepEqual((await change(request(reef, true))).project_stars, [reef])
})

test("No project still requires a verified local navigation snapshot", async (t) => {
  const { open, navigation, info, repo } = fixture(t)
  const raw = request("", true)
  const remote = open({ info: { ...info, kind: "remote" } })
  assert.deepEqual(await remote.change(raw), rejected)

  let listing
  function get() {
    if (listing instanceof Error) throw listing
    return listing
  }

  const { change } = open({ get })
  for (listing of [null, {}, { ...navigation, eventCursor: 19 }, { ...navigation, deleted: [] }]) {
    assert.deepEqual(await change(raw), rejected)
  }
  listing = new Error("Machine changed")
  assert.deepEqual(await change(raw), rejected)
  assert.deepEqual(readdirSync(repo), [])
  listing = { eventCursor: 21, projects: [] }
  assert.deepEqual((await change(raw)).project_stars, [""])
})

test("concurrent edits merge and stale retries cannot undo another window's edit", async (t) => {
  const { open, navigation } = fixture(t)
  const pending = Promise.withResolvers()
  const replies = [pending.promise]
  const first = open({ get: () => replies.shift() ?? navigation })
  const add = request(reef, true)
  const saving = first.change(add)
  const overlap = first.change(request(notes, true))
  const other = await open().change(request("", true))
  pending.resolve(navigation)
  assert.deepEqual(await overlap, rejected)
  assert.deepEqual(other.project_stars, [""])
  assert.deepEqual((await saving).project_stars, ["", reef])

  assert.deepEqual((await open().change(request(reef, false))).project_stars, [""])
  assert.deepEqual(await first.change(add), rejected)
  assert.deepEqual(open().view.project_stars, [""])
})

test("invalid profiles preserve Swift favorites and block all writes", async (t) => {
  const { open, path, seed, reads } = fixture(t, favorites(notesGroup))
  const before = open()
  const valid = { key: "a".repeat(64), favorite: true }
  const invalid = { ...valid, key: "not-a-digest" }
  for (const stars of [null, [invalid], [{ ...valid, favorite: 1 }], [valid, valid]]) {
    const text = JSON.stringify({ stars })
    seed(text)
    const { view, change } = open()
    assert.equal(view.project_star_error, true)
    assert.ok(!view.can_star_projects)
    assert.deepEqual(view.project_stars, [notes])
    assert.deepEqual(await change(request("", true)), rejected)
    assert.equal(readFileSync(path, "utf8"), text)
  }
  assert.deepEqual(reads, [])
  assert.deepEqual(await before.change(request(reef, true)), rejected)
  assert.deepEqual(reads, [["navigation"]])
  assert.equal(readFileSync(path, "utf8"), JSON.stringify({ stars: [valid, valid] }))
})

test("a full profile keeps other overrides and unknown fields during edits", async (t) => {
  const { open, path, seed } = fixture(t)
  assert.deepEqual((await open().change(request(reef, true))).project_stars, [reef])
  const [saved] = JSON.parse(readFileSync(path, "utf8")).stars
  const original = { ...saved, label: "preserve" }
  const others = Array.from({ length: 511 }, (_, index) => ({
    key: index.toString(16).padStart(64, "0"),
    favorite: false
  }))
  const full = JSON.stringify({ version: 2, stars: [original, ...others] })
  seed(full)

  const { view, change } = open()
  assert.deepEqual(view.project_stars, [reef])
  assert.deepEqual(await change(request(notes, true)), rejected)
  assert.equal(readFileSync(path, "utf8"), full)
  assert.deepEqual((await change(request(reef, false))).project_stars, [])
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    version: 2,
    stars: [...others, { ...original, favorite: false }]
  })
})
