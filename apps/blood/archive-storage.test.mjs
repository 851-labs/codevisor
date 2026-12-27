import assert from "node:assert/strict"
import { mkdirSync, renameSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { workspaceArchive } from "./archive-change.mjs"
import { createdAt, later, sessionId, setSession } from "./delivery-fixture.mjs"
import { frameData } from "./frame.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { worktree } from "./worktree.mjs"

const id = "workspace"
const name = "Workspace"
const scope = { serverId: "local", projectId: "project", createdAt }
const path = "GET /v1/projects/project/worktrees"
const rejected = { route: "@archive", ok: false, delivery: "rejected" }

function request(archived, ticket = "") {
  return "@archive:" + JSON.stringify({ id, name, archived, ticket })
}

function changes(workspace, cursor, warning) {
  if (warning === "missing") return ""
  const payload = { ...workspace }
  if (warning === "incomplete") payload.archiveRestoreIncomplete = true
  const event = {
    id: cursor,
    globalEventId: cursor,
    previousEventId: cursor - 1,
    kind: "workspace.updated",
    serverId: "local",
    subjectId: id,
    createdAt: later,
    payload
  }
  return "id: " + cursor + "\nevent: workspace.updated\ndata: " + JSON.stringify(event) + "\n\n"
}

async function folder(t, { archived = false, warning = "", occupied = false } = {}) {
  const entries = []
  const calls = []
  const routes = {
    [path]() {
      return { status: 200, body: entries }
    },
    "POST /v1/sessions/wait"(body) {
      calls.push("wait")
      return {
        status: 200,
        body: { timedOut: false, sessions: [{ id: body.ids[0], sidebarState: "idle" }] }
      }
    },
    "PATCH /v1/workspaces/workspace"(body, page) {
      calls.push(body)
      const { navigation } = page
      const [workspace] = navigation.workspaces
      const state = { isArchived: false, archivedAt: undefined }
      Object.assign(workspace, state)
      setSession(page, state)
      navigation.eventCursor++
      if (warning !== "incomplete") {
        mkdirSync(workspace.rootDirectory)
        delete navigation.checkouts[0].retiredAt
      }
      return { status: 200, body: workspace }
    }
  }
  const { root, pages, detail } = await localServer(t, { routes })
  const navigation = pages.get("/v1/navigation")
  const [workspace] = navigation.workspaces
  const [checkout] = navigation.checkouts
  const tree = join(root, "branch")
  const state = { isArchived: archived }
  if (archived) {
    state.archivedAt = later
    checkout.retiredAt = later
  } else {
    entries.push({ ...scope, id: "branch-id", path: tree, branch: "topic", name: "branch" })
  }
  if (!archived || occupied) mkdirSync(tree)
  Object.assign(workspace, { ...state, rootDirectory: tree })
  Object.assign(checkout, { path: tree, worktreeId: "branch-id", worktreeName: "branch" })
  setSession({ navigation, detail }, { ...state, cwd: tree, worktreeName: "branch" })
  const from = navigation.eventCursor
  routes["GET /v1/events?since=" + from] = () => {
    calls.push("replay")
    return { status: 200, events: changes(workspace, navigation.eventCursor, warning) }
  }
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  return { root, tree, entries, calls, client, navigation, info: pages.get("/v1/info") }
}

for (const [warning, delivery] of Object.entries({
  complete: "complete",
  missing: "unverified",
  incomplete: "incomplete"
})) {
  test("worktree restore checks the event stream when evidence is " + warning, async (t) => {
    const { client, calls } = await folder(t, { archived: true, warning })
    const review = await client.archive(request(true))
    assert.equal(review.worktree, true)
    assert.deepEqual(calls, [])
    const restored = await client.archive(request(true, review.ticket))
    assert.equal(restored.delivery, delivery)
    assert.equal(restored.workspace.id, id)
    assert.equal(restored.workspace.home.id, sessionId)
    assert.deepEqual(calls, [{ isArchived: false }, "replay"])
  })
}

test("a retired worktree path already in use cannot be restored over another directory", async (t) => {
  const { client, calls } = await folder(t, { archived: true, occupied: true })
  assert.deepEqual(await client.archive(request(true)), rejected)
  assert.deepEqual(calls, [])
})

for (const variant of ["branch", "redirect", "folder"]) {
  test("a replaced worktree " + variant + " invalidates consent", async (t) => {
    const { client, tree, entries, calls } = await folder(t)
    const review = await client.archive(request(false))
    assert.equal(review.worktree, true)
    if (variant === "branch") entries[0].branch = "different"
    else {
      renameSync(tree, tree + "-old")
      if (variant === "folder") mkdirSync(tree)
      else symlinkSync(tree + "-old", tree)
    }
    assert.deepEqual(await client.archive(request(false, review.ticket)), rejected)
    assert.deepEqual(calls, ["wait"])
  })
}

test("expired and reversed clocks refuse approval before any requests go out", async (t) => {
  const { info, root, entries, navigation, client } = await folder(t)
  const rows = client.snapshot.workspaces
  const writes = []
  let now = 1
  const handlers = workspaceArchive({
    repo: root,
    info,
    navigation,
    rows,
    clock: () => now,
    async get(key) {
      return key === "navigation" ? navigation : entries
    },
    async write(method, url) {
      writes.push([method, url])
    }
  })
  for (const next of [120001, 1]) {
    const review = await handlers.change(request(false))
    assert.equal(review.worktree, true)
    now = next
    assert.deepEqual(await handlers.change(request(false, review.ticket)), rejected)
    assert.deepEqual(writes, [])
  }
})

test("an ordinary checkout cannot remove its enclosing development repository", async (t) => {
  const { tree, entries, navigation, info } = await folder(t)
  const nested = join(tree, "client")
  mkdirSync(nested)
  const rows = [{ id, name, project: "Project" }]
  const { change } = workspaceArchive({
    repo: nested,
    info,
    navigation,
    rows,
    async get(key) {
      return key === "navigation" ? navigation : entries
    }
  })
  assert.equal(rows[0].archive_control, true)
  assert.deepEqual(await change(request(false)), rejected)
})

test("a mismatched secondary checkout does not offer a workspace archive action", async (t) => {
  const { root, navigation } = await folder(t)
  navigation.sessions[0].checkoutId = "other"
  const client = await worktree(root, { live: true })
  t.after(() => client.close())
  assert.equal(client.snapshot.workspaces[0].archive_control, undefined)
  assert.deepEqual(await client.archive(request(false)), rejected)
})

test("read-only frames review a managed worktree without a usable ticket or write", async (t) => {
  const { root, calls } = await folder(t)
  const values = { size: "420x320", scale: "2", worktree: [true], archive: [true], tab: sessionId }
  const client = await worktree(root, { frame: values })
  t.after(() => client.close())
  const frame = await frameData(values, client.snapshot, client.open)
  assert.equal(frame.archive.worktree, true)
  assert.equal(frame.archive.ticket, "read-only")
  assert.equal(client.archive, undefined)
  for (const invalid of [
    { archive: [true, true] },
    { palette: true },
    { rename: true },
    { preview: true },
    { tab: "" },
    { worktree: undefined }
  ]) {
    await assert.rejects(
      frameData({ ...values, ...invalid }, client.snapshot, () => assert.fail("unexpected read")),
      /--archive/
    )
  }
  assert.deepEqual(calls, [])
})
