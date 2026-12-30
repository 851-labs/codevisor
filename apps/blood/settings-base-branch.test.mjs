import assert from "node:assert/strict"
import { test } from "node:test"

import { branchPanel } from "./settings-base-branch.mjs"
import { click, expectFailure, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const tab = "branches"
const repoKey = "git.example/team/site"
const createdAt = "2026-02-01T00:00:00Z"
const later = "2026-02-02T00:00:00Z"
const main = { remote: "origin", branch: "main" }
const next = { remote: "mirror", branch: "release/next" }
const mainEntry = { ...main, isDefault: true }
const nextEntry = { ...next, isDefault: false }
const firstRead = "projects/site/git/branches"
const copyRead = "projects/copy/git/branches"

function project(id, fields = {}, location = {}) {
  const folder = {
    id: "loc-" + id,
    projectId: id,
    serverId: "server",
    folderPath: "/work/" + id,
    createdAt,
    isGitRepository: true,
    ...location
  }
  return { id, name: id, createdAt, origin: "codevisor", locations: [folder], ...fields }
}

function group() {
  return [
    project("copy", { repoKey, createdAt: later }),
    project("site", { repoKey, name: "Site", worktreeBase: main })
  ]
}

function fixture(projects = [project("site")], editable = true) {
  const info = { kind: "local", id: "server", machineId: "machine" }
  const navigation = { eventCursor: 7, projects, checkouts: [] }
  const listings = new Map([
    [firstRead, [mainEntry, nextEntry]],
    [copyRead, [mainEntry, nextEntry]]
  ])
  const reads = []
  const patches = []
  const state = { info, navigation, listings, reads, patches }

  function get(path) {
    reads.push(path)
    if (path === "navigation") return structuredClone(navigation)
    state.onFetch?.(path)
    const listing = listings.get(path)
    if (listing instanceof Error) throw listing
    return structuredClone(listing)
  }

  function write(method, path, body, status) {
    patches.push(structuredClone({ method, path, body, status }))
    const target = projects.find((item) => "projects/" + item.id === path)
    Object.assign(target, structuredClone(body))
    navigation.eventCursor++
    const receipt = structuredClone(target)
    state.onWrite?.(receipt)
    return receipt
  }

  const service = settingsService(
    { [tab]: branchPanel },
    { get, info, write: editable ? write : undefined }
  )
  state.service = service
  state.start = () => load(service, { ...open, tab })
  state.browse = async () => load(service, action(await state.start(), "Branches"))
  return state
}

function action(panel, title, row) {
  const buttons = [
    ...panel.actions,
    ...panel.groups.flatMap((section) =>
      section.rows.filter((item) => !row || item.title === row).flatMap((item) => item.actions)
    )
  ]
  const button = buttons.find((item) => item.title === title)
  assert.ok(button && !button.disabled, row ?? title)
  return click(panel, button.id, { confirmed: Boolean(button.confirm) })
}

function search(panel, query) {
  const request = action(panel, "Search")
  request.fields[0].value = query
  return request
}

function select(panel) {
  return action(panel, "Set Base", "mirror/release/next")
}

function patch(id) {
  return { method: "PATCH", path: "projects/" + id, body: { worktreeBase: next }, status: 200 }
}

test("read-only browsing shows only verified local Git choices and never fetches", async () => {
  const f = fixture(
    [
      ...group(),
      project("solo"),
      project("folder", {}, { isGitRepository: false }),
      project("plain", { repoKey: "git.example/mixed" }, { isGitRepository: false }),
      project("mirror", { repoKey: "git.example/mixed", createdAt: later }),
      project("away", {}, { serverId: "other" }),
      project("conflict", { machineId: "other" }),
      project("bot", { isBot: true }),
      project("scratch", { isScratch: true }),
      project("import", { origin: "imported" }),
      project("duplicate"),
      project("DUPLICATE"),
      project("claimed")
    ],
    false
  )
  f.navigation.checkouts.push({
    id: "x",
    serverId: "server",
    path: "/work/claimed",
    projectId: "solo"
  })
  const page = await f.start()
  assert.match(page.note, /read-only/i)
  assert.deepEqual(
    page.groups[0].rows.map(({ title, value, actions }) => [title, value, actions]),
    [
      ["Site", "origin/main", []],
      ["solo", "origin/main", []]
    ]
  )
  assert.deepEqual(page.actions, [])
  assert.deepEqual(f.service(line(click(page, 1, { confirmed: true }))), rejected)
  assert.deepEqual(f.reads, ["navigation"])
  assert.deepEqual(f.patches, [])
})

test("rejects foreign or stale navigation and shows an empty local list", async () => {
  const f = fixture([])
  assert.match((await f.start()).groups[0].note, /No local Git/)
  for (const fields of [{ machineId: "other" }, { serverId: "other" }, { eventCursor: -1 }]) {
    const invalid = fixture()
    Object.assign(invalid.navigation, fields)
    await expectFailure(invalid.service, { ...open, tab }, "unavailable")
  }
  f.info.kind = "cloud"
  await expectFailure(f.service, { ...open, tab }, "unavailable")
  assert.deepEqual(f.reads, ["navigation"])
})

test("explicit fetch merges in primary order, retains first defaults and shows the missing base", async () => {
  const f = fixture([
    ...group(),
    project("folder", { repoKey, createdAt: later }, { isGitRepository: false })
  ])
  f.listings.set(firstRead, [{ remote: "origin", branch: "trunk", isDefault: true }])
  f.listings.set(copyRead, [
    { remote: "origin", branch: "trunk", isDefault: false },
    { ...nextEntry, isDefault: true }
  ])
  const page = await f.start()
  const request = action(page, "Branches")
  assert.match(page.groups[0].rows[0].actions[0].confirm, /contact remotes.*prune/)
  assert.deepEqual(f.service(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(f.reads, ["navigation"])

  const detail = await load(f.service, request)
  const [current, remote] = detail.groups
  assert.equal(current.rows[0].title, "origin/main")
  assert.match(current.rows[0].detail, /Unavailable/)
  assert.deepEqual(current.rows[0].actions, [])
  assert.deepEqual(
    remote.rows.map(({ title, value }) => [title, value]),
    [
      ["origin/trunk", "Default"],
      ["mirror/release/next", ""]
    ]
  )
  assert.deepEqual(
    f.reads.filter((path) => path !== "navigation"),
    [firstRead, copyRead]
  )
  assert.deepEqual(f.patches, [])
})

test("search and paging are local, reload preserves the query and Back returns to projects", async () => {
  const f = fixture()
  const refs = Array.from({ length: 300 }, (_, i) => ({ ...nextEntry, branch: "topic/" + i }))
  f.listings.set(firstRead, [mainEntry, ...refs, nextEntry])
  const detail = await f.browse()
  const reads = [...f.reads]
  assert.deepEqual(detail.groups[1].rows[0].actions, [])
  const more = await load(f.service, action(detail, "More"))
  assert.notEqual(more.groups[1].rows[0].title, detail.groups[1].rows[0].title)
  const previous = await load(f.service, click(more, 0))
  assert.equal(previous.groups[1].rows[0].title, "origin/main")
  const found = await load(f.service, search(previous, "  R/ReLeAsE  "))
  assert.deepEqual(
    found.groups[1].rows.map((row) => row.title),
    ["mirror/release/next"]
  )
  assert.deepEqual(f.reads, reads)

  f.listings.set(firstRead, [mainEntry])
  const reloaded = await load(f.service, action(found, "Reload Branches"))
  assert.match(reloaded.groups[1].note, /No matching/)
  assert.equal(reloaded.fields[0].value, "R/ReLeAsE")
  const cleared = await load(f.service, action(reloaded, "Clear"))
  assert.equal(cleared.groups[1].rows.length, 1)
  const back = await load(f.service, click(cleared, 0))
  assert.equal(back.groups[0].rows[0].title, "site")
  assert.equal(f.reads.filter((path) => path === firstRead).length, 2)
  assert.deepEqual(f.patches, [])
})

test("empty and failed listings allow retry without exposing errors or unsafe refs", async () => {
  const f = fixture([project("site", { worktreeBase: { ...main, branch: "invalid-branch\nref" } })])
  f.listings.set(firstRead, new Error("private details"))
  const failed = await f.browse()
  assert.match(failed.groups[1].note, /unavailable/i)
  assert.doesNotMatch(JSON.stringify(failed), /private|invalid-branch/)
  f.listings.set(firstRead, [])
  const empty = await load(f.service, action(failed, "Reload Branches"))
  assert.match(empty.groups[1].note, /No remote branches/)
  f.listings.set(firstRead, [
    null,
    { ...mainEntry, remote: "a/b" },
    { ...mainEntry, isDefault: "yes" },
    ...["HEAD", "../a", "x//y", "x.lock", "a\u202eb", "ghp_synthetic", "界".repeat(200)].map(
      (branch) => ({ ...mainEntry, branch })
    ),
    nextEntry
  ])
  const recovered = await load(f.service, action(empty, "Reload Branches"))
  assert.deepEqual(
    recovered.groups[1].rows.map((row) => row.title),
    ["mirror/release/next"]
  )
})

test("confirmation binds a listed base to every changed Git member and verifies persistence", async () => {
  const projects = [
    ...group(),
    project("same", { repoKey, createdAt: later, worktreeBase: next }),
    project("plain", { repoKey, createdAt: later }, { isGitRepository: false }),
    project("other", { name: "Site" })
  ]
  const locations = projects[1].locations
  locations.push({ ...locations[0], id: "remote", folderPath: "/elsewhere", serverId: "other" })
  const f = fixture(projects)
  f.onWrite = (receipt) => {
    receipt.locations = receipt.locations.toReversed()
  }
  f.listings.set("projects/same/git/branches", [nextEntry])
  const root = await f.start()
  const site = root.groups[0].rows.find((row) => row.detail === repoKey)
  const detail = await load(f.service, click(root, site.actions[0].id, { confirmed: true }))
  const button = detail.groups[1].rows.find((row) => row.title === "mirror/release/next").actions[0]
  assert.match(button.confirm, /mirror\/release\/next.*Site.*3 local Git/)
  assert.ok(button.confirm.includes(repoKey))
  assert.equal(button.writing, true)
  const request = select(detail)
  assert.deepEqual(f.service(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(f.patches, [])
  request.fields[0].value = "origin/unlisted"
  projects.reverse()
  const saved = await load(f.service, request)
  assert.match(saved.note, /Saved/)
  assert.equal(saved.groups[0].rows[0].title, "mirror/release/next")
  assert.deepEqual(f.service(line(request)), rejected)
  assert.deepEqual(f.patches, [patch("site"), patch("copy")])
  const back = await load(f.service, click(saved, 0))
  assert.equal(
    back.groups[0].rows.find((row) => row.detail === repoKey).value,
    "mirror/release/next"
  )
})

test("a branch that disappears before confirmation cannot be saved", async () => {
  const f = fixture()
  const detail = await f.browse()
  f.listings.set(firstRead, [mainEntry])
  const result = await load(f.service, select(detail))
  assert.match(result.note, /unavailable/i)
  assert.deepEqual(f.patches, [])
})

test("rechecks local ownership before fetching and between checkouts", async () => {
  const f = fixture(group())
  const page = await f.start()
  f.navigation.projects[0].locations[0].folderPath = "/different"
  await expectFailure(f.service, action(page, "Branches"), "unconfirmed")
  assert.ok(f.reads.every((path) => path === "navigation"))

  const other = fixture(group())
  other.onFetch = () => {
    other.navigation.projects.pop()
  }
  await expectFailure(other.service, action(await other.start(), "Branches"), "unconfirmed")
  assert.deepEqual(
    other.reads.filter((path) => path !== "navigation"),
    [firstRead]
  )
})

test("stale confirmations cannot switch owners, overwrite another base or expand the group", async () => {
  for (const change of [
    (f) => {
      f.info.machineId = "other"
    },
    (f) => {
      f.navigation.eventCursor--
    },
    (f) => {
      f.navigation.projects[0].worktreeBase = next
    },
    (f) => {
      f.navigation.projects[0].locations[0].id = "replacement"
    },
    (f) => {
      f.navigation.projects[0].locations[0].isGitRepository = false
    },
    (f) => {
      f.navigation.projects.push(project("added", { repoKey }))
    },
    (f) => {
      f.navigation.checkouts[0].id = "new"
    }
  ]) {
    const f = fixture(group())
    f.navigation.checkouts.push({
      id: "old",
      projectId: "site",
      serverId: "server",
      path: "/work/site"
    })
    const detail = await f.browse()
    change(f)
    await expectFailure(f.service, select(detail), "unconfirmed")
    assert.deepEqual(f.patches, [])
  }
})

test("a changed group during refetch blocks the first PATCH", async () => {
  const f = fixture(group())
  const detail = await f.browse()
  f.onFetch = (path) => {
    if (path === copyRead) f.navigation.projects[1].locations[0].serverId = "away"
  }
  await expectFailure(f.service, select(detail), "unconfirmed")
  assert.deepEqual(f.patches, [])
})

test("a bad receipt, lost save or replaced peer stops a partial update without retry", async () => {
  for (const change of [
    (_, receipt) => {
      receipt.id = "other"
    },
    (_, receipt) => {
      receipt.worktreeBase = main
    },
    (_, receipt) => {
      receipt.locations[0].folderPath = "/work/elsewhere"
    },
    (projects) => {
      projects[1].worktreeBase = main
    },
    (projects) => {
      projects[0].locations[0].id = "new"
    }
  ]) {
    const projects = group()
    const f = fixture(projects)
    f.onWrite = (receipt) => change(projects, receipt)
    const request = select(await f.browse())
    await expectFailure(f.service, request, "unconfirmed")
    assert.deepEqual(f.service(line(request)), rejected)
    assert.deepEqual(f.patches, [patch("site")])
  }
})
