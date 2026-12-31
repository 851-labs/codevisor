import assert from "node:assert/strict"
import { test } from "node:test"

import { branchPanel } from "./settings-base-branch.mjs"
import { click, expectFailure, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const info = { kind: "local", id: "server", machineId: "machine" }
const main = { remote: "origin", branch: "main" }
const release = { remote: "upstream", branch: "release" }
const appBranches = "projects/app/git/branches"
const copyBranches = "projects/copy/git/branches"
const start = { ...open, tab: "branches" }

function checkout(id, worktreeBase) {
  const createdAt = "2026-01-01T00:00:00Z"
  const location = {
    id: "location-" + id,
    projectId: id,
    serverId: info.id,
    folderPath: "/src/" + id,
    createdAt,
    isGitRepository: id !== "folder"
  }
  return {
    id,
    name: id,
    createdAt,
    origin: "codevisor",
    repoKey: id === "unrelated" ? "example.org/other" : "example.org/app",
    locations: [location],
    worktreeBase
  }
}

function fixture() {
  const app = checkout("app", main)
  const copy = checkout("copy")
  const projects = [checkout("unrelated", release), copy, checkout("folder", release), app]
  const navigation = { eventCursor: 1, projects }
  const reads = []
  const writes = []

  function get(path) {
    reads.push(path)
    if (path === "navigation") return structuredClone(navigation)
    if (path === appBranches) return [{ ...main, isDefault: true }]
    if (path === copyBranches) return [{ ...release, isDefault: true }]
    throw new Error("Unexpected branch fetch")
  }

  function write(method, path, body, status) {
    writes.push({ method, path, body, status })
    const target = projects.find(({ id }) => path === "projects/" + id)
    Object.assign(target, structuredClone(body))
    navigation.eventCursor++
    return structuredClone(target)
  }

  const context = { get, info, write, project: app.id }
  const service = settingsService({ branches: branchPanel }, context)
  const fetches = () => reads.filter((path) => path !== "navigation")
  return { app, copy, projects, reads, writes, fetches, context, service }
}

function fetchRequest(root) {
  const [button] = root.groups[0].rows[0].actions
  assert.equal(button.title, "Fetch Branches")
  assert.match(button.confirm, /app.*contact remotes.*prune/)
  return click(root, button.id, { confirmed: true })
}

function select(panel, name) {
  const row = panel.groups[1].rows.find((item) => item.title === name)
  const [button] = row.actions
  assert.equal(button.title, "Set Base")
  assert.ok(button.confirm.includes(name))
  assert.match(button.confirm, /all 2 local Git checkouts/)
  return click(panel, button.id, { confirmed: true })
}

test("project root shows the first saved Git base without fetching or a Back link", async () => {
  const f = fixture()
  f.app.worktreeBase = null
  f.copy.worktreeBase = release
  const root = await branchPanel(f.context)
  assert.equal("back" in root, false)
  assert.equal(root.groups.length, 1)
  const [group] = root.groups
  assert.equal(group.title, "app")
  assert.equal(group.rows[0].title, "upstream/release")
  assert.doesNotMatch(group.rows[0].detail, /unavailable/i)
  assert.match(group.note, /differ.*align/i)
  assert.doesNotMatch(JSON.stringify(root), /unrelated|example\.org\/other/)
  assert.deepEqual(f.reads, ["navigation"])
  assert.deepEqual(f.writes, [])
})

test("read-only projects explain the unset fallback and offer no actions", async () => {
  const f = fixture()
  f.app.worktreeBase = null
  const root = await branchPanel({ ...f.context, write: undefined })
  assert.match(root.note, /read-only/i)
  const [group] = root.groups
  assert.equal(group.rows[0].title, "origin/main")
  assert.match(group.rows[0].detail, /No base branch is set/)
  assert.doesNotMatch(JSON.stringify(root), /differ|align|Fetch Branches/)
  assert.deepEqual(group.rows[0].actions ?? [], [])
  assert.deepEqual(root.actions ?? [], [])
  assert.deepEqual(f.reads, ["navigation"])
})

test("invalid, missing, secondary and unverified IDs cannot open the project list", async () => {
  const f = fixture()
  const directory = checkout("directory")
  directory.repoKey = "example.org/plain"
  directory.locations[0].isGitRepository = false
  f.projects.push(directory)
  for (const project of ["", null, 1, ["app"], "../app", "absent", "APP", "copy", "directory"]) {
    await assert.rejects(branchPanel({ ...f.context, project }))
  }
  f.copy.machineId = "foreign"
  await assert.rejects(branchPanel(f.context))
  assert.deepEqual(f.fetches(), [])
  assert.deepEqual(f.writes, [])
})

test("confirmed fetch, search, reload and Back stay in the selected project", async () => {
  const f = fixture()
  f.copy.worktreeBase = release
  const root = await load(f.service, start)
  assert.equal(root.groups[0].rows[0].title, "origin/main")
  assert.match(root.groups[0].note, /differ/i)
  const request = fetchRequest(root)
  assert.deepEqual(f.service(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(f.fetches(), [])

  const page = await load(f.service, request)
  assert.match(page.groups[0].note, /differ/i)
  const search = page.actions.find(({ title }) => title === "Search")
  const query = click(page, search.id)
  query.fields[0].value = "RELEASE"
  const found = await load(f.service, query)
  assert.deepEqual(
    found.groups[1].rows.map((row) => row.title),
    ["upstream/release"]
  )
  const reload = found.actions.find(({ title }) => title === "Reload Branches")
  assert.deepEqual(f.service(line(click(found, reload.id))), rejected)
  assert.deepEqual(f.fetches(), [appBranches, copyBranches])

  const refreshed = await load(f.service, click(found, reload.id, { confirmed: true }))
  assert.equal(refreshed.fields[0].value, "RELEASE")
  const back = await load(f.service, click(refreshed, 0))
  assert.equal(back.back, false)
  assert.deepEqual(back.groups, root.groups)
  assert.deepEqual(f.service(line(click(back, 0))), rejected)
  assert.deepEqual(f.fetches(), [appBranches, copyBranches, appBranches, copyBranches])
  assert.deepEqual(f.writes, [])
})

test("reselecting origin/main fills an unset peer and a new base updates both", async () => {
  const f = fixture()
  const root = await load(f.service, start)
  assert.match(root.groups[0].note, /differ/i)
  const page = await load(f.service, fetchRequest(root))
  const align = select(page, "origin/main")
  assert.deepEqual(f.service(line({ ...align, confirmed: false })), rejected)
  assert.deepEqual(f.fetches(), [appBranches, copyBranches])
  assert.deepEqual(f.writes, [])

  const aligned = await load(f.service, align)
  assert.equal(aligned.groups[0].note, "")
  assert.deepEqual(aligned.groups[1].rows[0].actions, [])
  assert.deepEqual(f.writes, [
    { method: "PATCH", path: "projects/copy", body: { worktreeBase: main }, status: 200 }
  ])

  const saved = await load(f.service, select(aligned, "upstream/release"))
  assert.deepEqual(f.writes.slice(1), [
    { method: "PATCH", path: "projects/app", body: { worktreeBase: release }, status: 200 },
    { method: "PATCH", path: "projects/copy", body: { worktreeBase: release }, status: 200 }
  ])
  const back = await load(f.service, click(saved, 0))
  assert.equal(back.back, false)
  assert.equal(back.groups[0].rows[0].title, "upstream/release")
  assert.doesNotMatch(JSON.stringify(back), /unrelated|differ/i)
})

test("Back rejects a lost group instead of showing another project", async () => {
  const f = fixture()
  const root = await load(f.service, start)
  const page = await load(f.service, fetchRequest(root))
  f.app.deletedAt = "2026-01-02T00:00:00Z"
  await expectFailure(f.service, click(page, 0), "unavailable")
  assert.deepEqual(f.fetches(), [appBranches, copyBranches])
  assert.deepEqual(f.writes, [])
})
