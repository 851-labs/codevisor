import assert from "node:assert/strict"
import { test } from "node:test"

import { deleteProjectPanel } from "./settings-delete-project.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const createdAt = "2026-02-01T00:00:00Z"
const later = "2026-02-02T00:00:00Z"
const repoKey = "git.example/team/site"
const keep = "Delete Project"
const files = "Delete Project and Files"

function project(id, path = "/work/" + id) {
  const location = {
    id: "loc-" + id,
    projectId: id,
    serverId: "server",
    folderPath: path,
    isGitRepository: true,
    createdAt
  }
  return { id, name: id, createdAt, origin: "codevisor", locations: [location] }
}

function navigation() {
  const site = { ...project("site"), name: "Site", repoKey }
  const copy = { ...project("copy"), createdAt: later, repoKey }
  copy.locations[0].isGitRepository = false
  const local = { serverId: "server", projectId: "site", createdAt }
  const workspace = { ...local, id: "workspace", mainSessionId: "chat" }
  const chat = { ...local, id: "chat", workspaceId: workspace.id, checkoutId: "branch" }
  const pane = {
    id: "pane",
    workspaceId: workspace.id,
    resourceKind: "session",
    resourceId: chat.id
  }
  return {
    eventCursor: 7,
    projects: [copy, site, project("other")],
    sessions: [chat, { ...local, id: "archived", isArchived: true }],
    workspaces: [workspace],
    panes: [{ ...pane, createdAt }],
    checkouts: [
      { ...local, id: "main", path: "/work/site" },
      { ...local, id: "branch", path: "/trees/branch", worktreeName: "branch" }
    ]
  }
}

function remove(listing, id) {
  const workspaces = listing.workspaces.filter((row) => row.projectId === id)
  listing.panes = listing.panes.filter((pane) => !workspaces.some((w) => w.id === pane.workspaceId))
  listing.projects = listing.projects.filter((row) => row.id !== id)
  for (const key of ["sessions", "workspaces", "checkouts"]) {
    listing[key] = listing[key].filter((row) => row.projectId !== id)
  }
  listing.eventCursor++
}

function fixture() {
  const info = { kind: "local", id: "server", machineId: "machine" }
  const listing = navigation()
  const writes = []
  const reads = []
  const state = { info, listing, writes, reads }

  function get(path) {
    reads.push(path)
    state.onRead?.(reads.length)
    return listing
  }

  function write(method, path, body, status) {
    writes.push([method, path, body, status])
    const id = path.split("?")[0].split("/")[1]
    if (!state.ignoreWrite) remove(listing, id)
    return state.afterWrite?.(id)
  }

  state.context = { get, info, write, project: "site" }
  state.start = () => deleteProjectPanel(state.context)
  return state
}

function action(page, title) {
  const button = page.actions.find((item) => item.title === title)
  assert.ok(button)
  return button
}

function request(id, query = "") {
  return ["DELETE", "projects/" + id + query, undefined, 204]
}

test("both options confirm every mixed group member and return IDs in Swift order", async () => {
  const options = [
    [keep, ""],
    [files, "?deleteFiles=true"]
  ]
  for (const [option, query] of options) {
    const f = fixture()
    const root = await f.start()
    assert.equal(Object.hasOwn(root, "back"), false)
    const button = action(root, option)
    assert.equal(button.destructive, true)
    assert.match(button.confirm, /Site.*2 local locations.*\/work\/site.*\/work\/copy/)
    assert.match(button.confirm, /1 workspace.*2 chats.*worktrees.*uncommitted.*cannot be undone/i)
    assert.match(button.confirm, /1 recorded worktree checkout/)
    if (option === files) assert.match(button.confirm, /delete.*all files/i)
    else assert.match(button.confirm, /keep the project folders/i)

    f.listing.projects.reverse()
    f.listing.eventCursor++
    const done = await button.change()
    assert.deepEqual(done.deletedProjects, ["site", "copy"])
    assert.equal(done.actions, undefined)
    assert.equal(done.back, undefined)
    assert.deepEqual(f.writes, [request("site", query), request("copy", query)])
    assert.ok(f.reads.every((path) => path === "navigation"))
    await assert.rejects(action(root, keep).change())
    assert.equal(f.writes.length, 2)
  }
})

test("a solo folder stays bound to its original project even with a matching name", async () => {
  const f = fixture()
  f.context.project = "other"
  f.listing.projects[2].name = "Site"
  const page = await f.start()
  const button = action(page, keep)
  assert.match(button.confirm, /1 local location.*\/work\/other/)
  assert.doesNotMatch(button.confirm, /\/work\/site/)
  f.listing.sessions[0].title = "Unrelated update"
  const result = await button.change()
  assert.deepEqual(result.deletedProjects, ["other"])
  assert.deepEqual(f.writes, [request("other")])
})

test("read-only access and cancelled confirmations cannot issue DELETE", async () => {
  const f = fixture()
  const page = await deleteProjectPanel({ ...f.context, write: undefined })
  assert.match(page.note, /read-only/i)
  assert.equal(page.actions, undefined)
  const service = settingsService({ projects: deleteProjectPanel }, f.context)
  const panel = await load(service, { ...open, tab: "projects" })
  for (const title of [keep, files]) {
    const button = action(panel, title)
    assert.equal(button.writing, true)
    assert.equal(button.destructive, true)
    assert.deepEqual(service(line(click(panel, button.id))), rejected)
  }
  assert.deepEqual(f.writes, [])
})

test("requires the exact local primary and complete current navigation", async () => {
  for (const id of ["SITE", "copy", "site?deleteFiles=true", "missing", undefined]) {
    const f = fixture()
    f.context.project = id
    await assert.rejects(f.start())
    assert.deepEqual(f.writes, [])
  }
  for (const patch of [
    { deleted: [] },
    { eventCursor: -1 },
    { eventCursor: 2.5 },
    { machineId: "foreign" },
    { serverId: "foreign" },
    { sessions: undefined },
    { workspaces: undefined },
    { panes: undefined },
    { checkouts: undefined }
  ]) {
    const f = fixture()
    Object.assign(f.listing, patch)
    await assert.rejects(f.start())
    assert.deepEqual(f.writes, [])
  }
})

test("a filtered or unsupported repository peer blocks both options", async () => {
  for (const patch of [
    { isBot: true },
    { isHidden: true },
    { hidden: true },
    { isScratch: true },
    { origin: "imported" },
    { createdAt: "invalid" },
    { isCloning: true },
    { machineId: "foreign" },
    { serverId: "foreign" },
    { locations: [] }
  ]) {
    const f = fixture()
    Object.assign(f.listing.projects[0], patch)
    await assert.rejects(f.start())
    assert.deepEqual(f.writes, [])
  }
})

test("refuses ambiguous locations, foreign dependents and conflicting owner links", async () => {
  for (const alter of [
    (n) => n.projects.push(project("SITE")),
    (n) => n.projects.push(project("alias", "/WORK/SITE")),
    (n) => n.projects[0].locations.push({ ...project("copy").locations[0], id: "second" }),
    (n) => n.projects[0].locations.push({ ...n.projects[0].locations[0], id: "y", serverId: "x" }),
    (n) => Object.assign(n.projects[0].locations[0], { isHidden: true }),
    (n) => Object.assign(n.projects[0].locations[0], { machineId: "away" }),
    (n) => Object.assign(n.projects[0].locations[0], { createdAt: "unknown" }),
    (n) => Object.assign(n.checkouts[0], { projectId: "other" }),
    (n) => Object.assign(n.checkouts[1], { machineId: "away" }),
    (n) => Object.assign(n.sessions[0], { serverId: "away" }),
    (n) => Object.assign(n.sessions[0], { projectId: "other" }),
    (n) => n.sessions.push({ ...n.sessions[0], id: "stray", projectId: "other" }),
    (n) => Object.assign(n.workspaces[0], { projectId: "SITE" }),
    (n) => Object.assign(n.panes[0], { resourceServerId: "away" })
  ]) {
    const f = fixture()
    alter(f.listing)
    await assert.rejects(f.start())
    assert.deepEqual(f.writes, [])
  }
})

test("one protected or overlapping folder blocks file deletion for the group", async () => {
  for (const path of [
    "/work",
    "/Users/example",
    "/Users/example/Documents",
    "/Users/example/.ssh",
    "/Users/example/codevisor",
    "/System/Library",
    "/Volumes/Data",
    "/work/site/nested",
    "/work/OTHER/nested",
    "/trees/branch/nested"
  ]) {
    const f = fixture()
    f.listing.projects[0].locations[0].folderPath = path
    const page = await f.start()
    assert.deepEqual(
      page.actions.map((item) => item.title),
      [keep],
      path
    )
    assert.match(page.note, /file deletion is unavailable/i)
    assert.deepEqual(f.writes, [])
  }
})

test("never truncates a folder out of a destructive confirmation", async () => {
  const f = fixture()
  f.listing.projects[0].locations[0].folderPath = "/work/" + "deep/".repeat(410) + "site"
  await assert.rejects(f.start())
  assert.deepEqual(f.writes, [])
})

test("cannot confirm a changed project, location, checkout, chat or owner", async () => {
  for (const alter of [
    (n) => n.eventCursor--,
    (n) => Object.assign(n.projects[0], { repoKey: "git.example/other" }),
    (n) => Object.assign(n.projects[0], { createdAt }),
    (n) => Object.assign(n.projects[1], { name: "Renamed" }),
    (n) => Object.assign(n.projects[1].locations[0], { id: "replaced" }),
    (n) => Object.assign(n.projects[1].locations[0], { createdAt: later }),
    (n) => Object.assign(n.projects[0].locations[0], { folderPath: "/work/new" }),
    (n) => Object.assign(n.checkouts[0], { createdAt: later }),
    (n) => Object.assign(n.checkouts[1], { path: "/trees/new" }),
    (n) => Object.assign(n.sessions[0], { id: "replaced" }),
    (n) => n.sessions.pop(),
    (n) => n.projects.push({ ...project("third"), repoKey }),
    (n) => n.projects.push(project("child", "/work/copy/child")),
    (n) =>
      n.sessions.push({
        ...n.sessions[1],
        id: "foreign",
        projectId: "other",
        cwd: "/work/copy/child"
      }),
    (_, info) => Object.assign(info, { machineId: "away" }),
    (_, info) => Object.assign(info, { kind: "cloud" })
  ]) {
    const f = fixture()
    const page = await f.start()
    alter(f.listing, f.info)
    await assert.rejects(action(page, files).change())
    assert.deepEqual(f.writes, [])
  }
})

test("rechecks the remaining scope after DELETE and again before the next one", async () => {
  for (const read of [3, 4]) {
    for (const alter of [
      (n) => n.projects.shift(),
      (n) => n.projects.push({ ...project("new"), repoKey, isBot: true }),
      (n) => n.projects.push(project("SITE")),
      (n) => n.projects.push(project("new", "/work/site")),
      (n) => Object.assign(n.projects[0].locations[0], { machineId: "away" }),
      (n) => Object.assign(n.projects[0], { createdAt }),
      (n) => n.sessions.push(navigation().sessions[1]),
      (n) => n.panes.push({ ...navigation().panes[0], id: "orphan" }),
      (n) => n.eventCursor--,
      (_, info) => Object.assign(info, { id: "away" })
    ]) {
      const f = fixture()
      f.onRead = (index) => {
        if (index === read) alter(f.listing, f.info)
      }
      await assert.rejects(action(await f.start(), keep).change())
      assert.deepEqual(f.writes, [request("site")])
    }
  }
})

test("uncertain responses and incomplete readback consume both actions without retry", async () => {
  for (const failure of ["timeout", "body", "unchanged", "cursor", "read", "residue"]) {
    const f = fixture()
    f.ignoreWrite = failure === "unchanged"
    f.afterWrite = () => {
      if (failure === "timeout") throw new Error("timeout")
      if (failure === "body") return { status: 204 }
      if (failure === "cursor") f.listing.eventCursor--
      if (failure === "residue") f.listing.checkouts.push(navigation().checkouts[0])
      return undefined
    }
    f.onRead = (index) => {
      if (index === 3 && failure === "read") throw new Error("unavailable")
    }
    const page = await f.start()
    await assert.rejects(action(page, files).change())
    await assert.rejects(action(page, keep).change())
    assert.deepEqual(f.writes, [request("site", "?deleteFiles=true")], failure)
  }
})

test("the final readback also rejects a resurrected member and concurrent reuse", async () => {
  const f = fixture()
  f.afterWrite = (id) => {
    if (id === "copy") f.listing.projects.push(project("site"))
  }
  const page = await f.start()
  const first = action(page, keep).change()
  await assert.rejects(action(page, files).change())
  await assert.rejects(first)
  assert.deepEqual(f.writes, [request("site"), request("copy")])
})
