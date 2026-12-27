import assert from "node:assert/strict"
import { basename } from "node:path"
import { test } from "node:test"

import { archiveViews } from "./archives.mjs"
import { createdAt, later, sessionId, setSession } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { projectNavigation, worktree } from "./worktree.mjs"

const id = "workspace"
const name = "Workspace"
const tab = "archive:pane"
const route = "@archive"
const rejected = { route, ok: false, delivery: "rejected" }
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const list = "GET /v1/projects/project/worktrees"
const wait = "POST /v1/sessions/wait"
const archive = "POST /v1/workspaces/workspace/archive"
const patch = "PATCH /v1/workspaces/workspace"
const checkIdle = [wait, { ids: [sessionId], until: ["idle"], timeoutMs: 0 }]
const idle = { timedOut: false, sessions: [{ id: sessionId, sidebarState: "idle" }] }
const receipt = { status: 200, body: { archived: true, workspaceId: id } }

function request(archived, ticket = "", fields = {}) {
  return route + ":" + JSON.stringify({ id, name, archived, ticket, ...fields })
}

function setArchived(page, isArchived) {
  const change = { isArchived, archivedAt: isArchived ? later : undefined }
  Object.assign(page.navigation.workspaces[0], change)
  setSession(page, change)
  page.navigation.eventCursor++
}

function archiveWorkspace(page) {
  setArchived(page, true)
  return receipt
}

function patchWorkspace(page, body) {
  const [workspace] = page.navigation.workspaces
  if (body.isArchived === false) setArchived(page, false)
  else {
    Object.assign(workspace, body)
    page.navigation.eventCursor++
  }
  return { status: 200, body: workspace }
}

function endpoints({ waitReply = idle, post = archiveWorkspace }) {
  const calls = []
  const records = []
  const routes = {
    [list]() {
      calls.push([list])
      return { status: 200, body: records }
    },
    [wait](body) {
      calls.push([wait, body])
      return { status: 200, body: waitReply }
    },
    [archive](body, page) {
      calls.push([archive, body])
      return post(page)
    },
    [patch](body, page) {
      calls.push([patch, body])
      return patchWorkspace(page, body)
    }
  }
  return { routes, calls, records }
}

async function fixture(t, { prepare, ...options } = {}) {
  const { routes, calls, records } = endpoints(options)
  const { root, pages, detail, prompts } = await localServer(t, { routes })
  const info = pages.get("/v1/info")
  const navigation = pages.get("/v1/navigation")
  prepare?.({ navigation, detail })
  pages.set("/v1/fs/entries", { path: root, entries: [] })

  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  t.after(() => assert.deepEqual(prompts, []))
  return { client, root, info, navigation, calls, records }
}

async function review({ client, calls }, archived = false) {
  const { ticket, ...reply } = await client.archive(request(archived))
  assert.deepEqual(reply, {
    route,
    ok: true,
    key: id,
    name,
    archived,
    worktree: false,
    delivery: "review"
  })
  assert.match(ticket, uuid)
  assert.deepEqual(calls.splice(0), [[list]])
  return request(archived, ticket)
}

function checkConfirmation(calls, expected) {
  const seen = calls.splice(0)
  const reads = seen.filter(([key]) => key === list)
  const writes = seen.filter(([key]) => key !== list)
  assert.deepEqual(reads, [[list]])
  assert.deepEqual(writes, expected)
}

function changed(reply, options = {}) {
  const { wasArchived = false, delivery = "complete", pinned = [], before = "" } = options
  const { workspace, ...result } = reply
  assert.deepEqual(result, {
    route,
    ok: true,
    key: id,
    name,
    archived: wasArchived,
    delivery,
    before,
    pinned,
    pin_error: false
  })
  assert.equal(workspace.id, id)
  assert.equal(workspace.name, name)
  assert.equal(workspace.project, "Project")
  assert.equal(workspace.archive_control, true)
  assert.equal(workspace.archived ?? false, !wasArchived)
  return workspace
}

async function readActive(client, workspace) {
  assert.equal(workspace.home.id, sessionId)
  assert.equal(workspace.pinnable, true)
  assert.equal(workspace.rename, true)
  assert.equal((await client.open(workspace.home.folder)).ok, true)

  const page = await client.open(workspace.home.id)
  assert.equal(page.route, sessionId)
  assert.equal(page.lines.at(-1).text, "private reply")
  assert.match(page.ticket, uuid)
  return page.ticket
}

async function readHistory(client, workspace) {
  assert.equal(workspace.section, "archived")
  assert.equal(workspace.archive_rank, 1)
  assert.equal(workspace.home.id, tab)
  assert.equal(workspace.home.kind, "chat")
  assert.ok(!workspace.pinnable)
  assert.ok(!workspace.rename)
  assert.ok(!workspace.home.folder)
  await assert.rejects(client.open(sessionId))

  const page = await client.open(workspace.home.id)
  assert.equal(page.route, tab)
  assert.equal(page.ok, true)
  assert.equal(page.ticket, undefined)
  assert.deepEqual(
    page.lines.map((line) => line.text),
    ["private prompt", "private reply"]
  )
}

test("only live worktrees expose archive for the exact current workspace", async (t) => {
  const { client, root, calls } = await fixture(t)
  for (const mode of [{}, { frame: {} }, { manageHarnesses: true }]) {
    const view = await worktree(root, mode)
    t.after(() => view.close())
    assert.equal(view.archive, undefined)
    assert.ok(!view.snapshot.workspaces[0].archive_control)
  }
  assert.equal(typeof client.archive, "function")
  assert.equal(client.snapshot.workspaces[0].archive_control, true)
  await assert.rejects(client.open(request(false)))

  for (const fields of [{ id: "WORKSPACE" }, { name: "workspace" }, { archived: "false" }]) {
    assert.deepEqual(await client.archive(request(false, "", fields)), rejected)
  }
  assert.deepEqual(await client.archive(request(true)), rejected)
  assert.deepEqual(calls, [])
})

test("an archive preview cannot authorize a live confirmation", async (t) => {
  const f = await fixture(t)
  const preview = await worktree(f.root, { frame: { archive: [true] } })
  t.after(() => preview.close())
  assert.equal(preview.archive, undefined)
  const page = await preview.open("@archive-review:" + id)
  assert.equal(page.delivery, "review")
  assert.equal(page.ticket, "read-only")
  assert.deepEqual(f.calls.splice(0), [[list]])

  await review(f)
  assert.deepEqual(await f.client.archive(request(false, page.ticket)), rejected)
  assert.deepEqual(f.calls, [])
})

test("archive and restore replace routes and preserve pin and rename controls", async (t) => {
  const f = await fixture(t)
  const { client, calls } = f
  const [original] = client.snapshot.workspaces
  const ticket = await readActive(client, original)
  const pin = "@pin:" + JSON.stringify({ id, pinned: true })
  const unpin = "@pin:" + JSON.stringify({ id, pinned: false })
  const rename = "@rename:" + JSON.stringify({ id, before: name, name: "New name" })
  assert.deepEqual((await client.pin(pin)).pinned, [id])

  const confirm = await review(f)
  const archived = changed(await client.archive(confirm))
  checkConfirmation(calls, [checkIdle, [archive, {}]])
  await readHistory(client, archived)
  await assert.rejects(client.open(original.home.folder))
  assert.deepEqual(await client.pin(unpin), { route: "@pin", ok: false })
  assert.deepEqual(await client.rename(rename), { route: "@rename", ok: false })

  const restore = await review(f, true)
  const active = changed(await client.archive(restore), { wasArchived: true, pinned: [id] })
  checkConfirmation(calls, [[patch, { isArchived: false }]])
  await assert.rejects(client.open(tab))
  const stale = { ticket, session: sessionId, text: "Old draft", retry: false }
  assert.equal(await client.submit(stale), "blocked")
  assert.notEqual(await readActive(client, active), ticket)

  assert.deepEqual((await client.pin(unpin)).pinned, [])
  assert.equal((await client.rename(rename)).name, "New name")
  assert.deepEqual(calls, [[patch, { name: "New name", hasCustomName: true }]])
})

function addNeighbor(page) {
  const [workspace] = page.navigation.workspaces
  workspace.sidebarPosition = "a"
  page.navigation.workspaces.push({
    ...workspace,
    id: "neighbor",
    name: "Neighbor",
    handle: "neighbor",
    mainSessionId: undefined,
    sidebarPosition: "b"
  })
}

test("archiving a pinned workspace leaves pin changes on other rows independent", async (t) => {
  const f = await fixture(t, { prepare: addNeighbor })
  const pin = (key) => f.client.pin("@pin:" + JSON.stringify({ id: key, pinned: true }))
  assert.deepEqual((await pin(id)).pinned, [id])
  const archived = await f.client.archive(await review(f))
  assert.equal(archived.workspace.archived, true)
  assert.deepEqual((await pin("neighbor")).pinned, ["neighbor"])
  f.calls.length = 0
  const restored = await f.client.archive(await review(f, true))
  assert.deepEqual(restored.pinned.toSorted(), ["neighbor", id])
})

function existingArchive(page) {
  addNeighbor(page)
  setArchived(page, true)
}

test("an archive present at launch restores before the next active workspace", async (t) => {
  const f = await fixture(t, { prepare: existingArchive })
  const [neighbor, archived] = f.client.snapshot.workspaces
  assert.equal(neighbor.id, "neighbor")
  assert.equal(archived.archive_control, true)
  await readHistory(f.client, archived)

  const restore = await review(f, true)
  const reply = await f.client.archive(restore)
  const active = changed(reply, { wasArchived: true, before: "neighbor" })
  checkConfirmation(f.calls, [[patch, { isArchived: false }]])
  await assert.rejects(f.client.open(tab))
  await readActive(f.client, active)
})

test("a new review invalidates the previous ticket before any idle check or write", async (t) => {
  const f = await fixture(t)
  const first = await review(f)
  const second = await review(f)
  assert.notEqual(first, second)
  assert.deepEqual(await f.client.archive(first), rejected)
  assert.deepEqual(f.calls, [])
})

test("a new pane revision invalidates review even for a still eligible chat", async (t) => {
  const f = await fixture(t)
  const confirm = await review(f)
  f.navigation.panes[0].revision++
  f.navigation.eventCursor++
  const active = projectNavigation(f.info, f.navigation)
  assert.equal(active.routes.get(sessionId).workspaceId, id)

  assert.deepEqual(await f.client.archive(confirm), rejected)
  checkConfirmation(f.calls, [checkIdle])
  await review(f)
})

test("a worktree claiming the ordinary folder blocks review and confirmation", async (t) => {
  const f = await fixture(t)
  const confirm = await review(f)
  f.records.push({
    id: "unexpected-tree",
    projectId: "project",
    serverId: f.info.id,
    name: basename(f.root),
    branch: "topic",
    path: f.root,
    createdAt
  })

  assert.deepEqual(await f.client.archive(confirm), rejected)
  checkConfirmation(f.calls, [checkIdle])
  assert.deepEqual(await f.client.archive(request(false)), rejected)
  assert.deepEqual(f.calls, [[list]])
})

test("newer navigation refreshes the routes after a lost archive receipt", async (t) => {
  const f = await fixture(t, {
    post(page) {
      setArchived(page, true)
      return { disconnect: true }
    }
  })
  const confirm = await review(f)
  const workspace = changed(await f.client.archive(confirm), { delivery: "unverified" })
  checkConfirmation(f.calls, [checkIdle, [archive, {}]])
  await readHistory(f.client, workspace)
  assert.deepEqual(await f.client.archive(confirm), rejected)
  assert.deepEqual(f.calls, [])
})

test("a receipt cannot authorize an archived tab without a newer navigation cursor", async (t) => {
  const f = await fixture(t, {
    post(page) {
      const cursor = page.navigation.eventCursor
      setArchived(page, true)
      page.navigation.eventCursor = cursor
      return receipt
    }
  })
  const confirm = await review(f)
  assert.deepEqual(await f.client.archive(confirm), { route, ok: false, delivery: "unknown" })
  checkConfirmation(f.calls, [checkIdle, [archive, {}]])
  assert.equal(archiveViews(f.info, f.navigation).routes.get(tab).sessionId, sessionId)
  await assert.rejects(f.client.open(tab))
})

for (const [reason, waitReply] of Object.entries({
  "times out despite an idle chat": { ...idle, timedOut: true },
  "identifies another chat": { ...idle, sessions: [{ id: "other", sidebarState: "idle" }] },
  "reports a busy chat": { ...idle, sessions: [{ id: sessionId, sidebarState: "inProgress" }] }
})) {
  test("confirmation stops before archive when the wait " + reason, async (t) => {
    const f = await fixture(t, { waitReply })
    const confirm = await review(f)
    assert.deepEqual(await f.client.archive(confirm), rejected)
    assert.deepEqual(f.calls.splice(0), [checkIdle])

    assert.deepEqual(await f.client.archive(confirm), rejected)
    assert.deepEqual(f.calls, [])
    assert.equal((await f.client.open(sessionId)).ok, true)
  })
}
