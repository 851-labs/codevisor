import assert from "node:assert/strict"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

import { later } from "./delivery-fixture.mjs"
import { documentServer, registerDocument } from "./save-document-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posix = { skip: process.platform === "win32" }
const original = "Notes\n"
const edited = "New notes\n"
const move = "POST /v1/fs/move"

function patch(pane) {
  return "PATCH /v1/workspaces/" + pane.workspaceId + "/panes/" + pane.id
}

async function open(t, { duplicate = false, reply } = {}) {
  const routes = {}
  const server = await documentServer(t, { routes, content: original })
  const { root, folder, path: from, previewPath, puts, requests } = server
  const to = join(root, "Meeting notes.txt")
  const navigation = server.pages.get("/v1/navigation")
  const file = navigation.panes.find((pane) => pane.paneType === "file")
  if (duplicate) navigation.panes.push({ ...file, id: "another" })
  const panes = navigation.panes.filter((pane) => pane.paneType === "file")
  registerDocument(routes, to, puts)
  routes["GET /v1/fs/entries?" + new URLSearchParams({ path: root, showHidden: true })] = () => ({
    status: 200,
    body: {
      path: root,
      entries: [from, to, previewPath].filter(existsSync).map((path) => ({
        path,
        name: basename(path),
        isDirectory: false,
        isSymbolicLink: false
      }))
    }
  })
  routes[move] = (body) => {
    assert.deepEqual(body, { from, to })
    renameSync(from, to)
    return { status: 200, body: { path: to } }
  }
  for (const pane of panes) {
    routes[patch(pane)] = (body) => {
      assert.deepEqual(body, { resourceId: to, title: basename(to) })
      const updated = { ...pane, ...body, revision: pane.revision + 1 }
      if (reply) return reply(pane, updated)
      Object.assign(pane, updated)
      return { status: 200, body: updated }
    }
  }

  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const listing = await client.open(folder)
  const entry = listing.entries.find((row) => row.title === basename(from))
  assert.ok(listing.create_key)
  assert.ok(panes.some((pane) => entry.id === "file:" + pane.id))
  const pages = []
  for (const pane of panes) {
    const page = await client.open("file:" + pane.id)
    assert.equal(page.route, "file:" + pane.id)
    assert.equal(page.document_save, true)
    assert.match(page.document_id, /^document:\d+$/)
    pages.push(page)
  }
  const input = {
    ticket: 1,
    key: listing.create_key,
    root: folder,
    parent: listing.route,
    id: entry.id,
    name: basename(to)
  }
  function rename(fields = {}) {
    return client.open("@rename-entry:" + JSON.stringify({ ...input, ...fields }))
  }
  const writes = () => requests.filter((request) => !request.startsWith("GET "))
  return { server, client, navigation, file, panes, pages, input, from, to, rename, writes }
}

function save(client, page, ticket) {
  return client.saveDocument({
    route: page.route,
    key: page.document_id,
    version: page.document_version,
    ticket,
    text: edited
  })
}

function expectDispatch(f) {
  const [first, ...patches] = f.writes()
  assert.equal(first, move)
  assert.deepEqual(patches.toSorted(), f.panes.map(patch).toSorted())
  assert.equal(existsSync(f.from), false)
  assert.equal(readFileSync(f.to, "utf8"), original)
}

async function expectRenamed(f) {
  const receipt = await f.rename()
  assert.equal(receipt.create_status, "renamed")
  assert.equal(receipt.ok, true)
  assert.equal(receipt.create_ticket, f.input.ticket)
  assert.equal(receipt.entries.length, 1)
  assert.equal(receipt.entries[0].id, f.input.id)
  assert.equal(receipt.entries[0].title, basename(f.to))
  expectDispatch(f)
  assert.deepEqual(receipt.rename_routes.toSorted(), f.pages.map((page) => page.route).toSorted())
  const { requests } = f.server
  for (const pane of f.panes) {
    assert.ok(requests.lastIndexOf("GET /v1/navigation") > requests.lastIndexOf(patch(pane)))
  }
}

async function expectStaleSaveRefused(f) {
  const writes = f.writes()
  writeFileSync(f.from, original, { flag: "wx" })
  for (const page of f.pages) {
    const result = await save(f.client, page, "stale-" + page.route.slice(5))
    assert.equal(result.ok, false)
  }
  assert.deepEqual(f.writes(), writes)
  assert.deepEqual(f.server.puts, [])
  assert.equal(readFileSync(f.from, "utf8"), original)
  assert.equal(readFileSync(f.to, "utf8"), original)
}

async function reread(f, page) {
  const start = f.server.requests.length
  const next = await f.client.open(page.route)
  const read = "GET /v1/fs/document?" + new URLSearchParams({ path: f.to })
  assert.ok(f.server.requests.slice(start).includes(read))
  assert.equal(next.route, page.route)
  assert.equal(next.document_id, page.document_id)
  assert.equal(next.document_save, true)
  return next
}

test("a rename keeps file and document IDs but requires a new read for Save", posix, async (t) => {
  const f = await open(t)
  await expectRenamed(f)
  await expectStaleSaveRefused(f)
  assert.equal(f.input.id, f.server.tab)
  const next = await reread(f, f.pages[0])
  assert.equal((await save(f.client, next, "fresh")).ok, true)
  assert.deepEqual(f.server.puts, [{ path: f.to, content: edited, version: next.document_version }])
  assert.equal(readFileSync(f.to, "utf8"), edited)
  assert.equal(readFileSync(f.from, "utf8"), original)
  const listing = await f.client.open(f.server.folder)
  const renamed = listing.entries.find((row) => row.title === basename(f.to))
  const replacement = listing.entries.find((row) => row.title === basename(f.from))
  assert.equal(renamed.id, f.input.id)
  assert.notEqual(replacement.id, f.input.id)
  assert.notEqual((await f.client.open(replacement.id)).document_id, next.document_id)
})

test("one move updates both registered panes sharing a document", posix, async (t) => {
  const f = await open(t, { duplicate: true })
  assert.equal(f.pages[0].document_id, f.pages[1].document_id)
  await expectRenamed(f)
  await expectStaleSaveRefused(f)
  await reread(f, f.pages[0])
  const next = await reread(f, f.pages[1])
  assert.equal((await save(f.client, next, "shared")).ok, true)
  assert.deepEqual(f.server.puts, [{ path: f.to, content: edited, version: next.document_version }])
})

async function expectNoWrite(f, fields) {
  const receipt = await f.rename(fields)
  assert.equal(receipt.ok, false)
  assert.deepEqual(f.writes(), [])
  assert.equal(readFileSync(f.from, "utf8"), original)
  assert.equal(existsSync(f.to), false)
}

test("a pane recreated under the listed ID cannot authorize a move", posix, async (t) => {
  const f = await open(t)
  f.file.createdAt = later
  await expectNoWrite(f)
})

test("a caller cannot add a forged source path to a registered rename", posix, async (t) => {
  const f = await open(t)
  await expectNoWrite(f, { from: f.server.previewPath })
})

test("an unlisted duplicate pane cannot substitute for the granted source ID", posix, async (t) => {
  const f = await open(t, { duplicate: true })
  const other = f.pages.find((page) => page.route !== f.input.id)
  await expectNoWrite(f, { id: other.route })
})

test("archiving the workspace revokes a listed file rename", posix, async (t) => {
  const f = await open(t)
  f.navigation.workspaces[0].isArchived = true
  await expectNoWrite(f)
})

test("a pane transferred to another workspace cannot authorize a move", posix, async (t) => {
  const f = await open(t)
  const [workspace] = f.navigation.workspaces
  const other = { ...workspace, id: "other", handle: "other", mainSessionId: null }
  f.navigation.workspaces.push(other)
  f.file.workspaceId = other.id
  await expectNoWrite(f)
})

async function expectUnconfirmed(t, reply) {
  const f = await open(t, { reply })
  const receipt = await f.rename()
  assert.equal(receipt.create_status, "unconfirmed")
  assert.equal(receipt.ok, false)
  assert.deepEqual(receipt.entries, [])
  expectDispatch(f)
  await expectStaleSaveRefused(f)
  assert.equal((await f.rename()).create_status, "blocked")
  assert.deepEqual(f.writes(), [move, patch(f.file)])
}

test("a failed PATCH leaves the move unconfirmed and cannot be retried", posix, async (t) => {
  await expectUnconfirmed(t, () => ({ status: 503, body: { error: "Unavailable" } }))
})

test("a PATCH returning another pane fails even when navigation changed", posix, async (t) => {
  await expectUnconfirmed(t, (pane, updated) => {
    Object.assign(pane, updated)
    return { status: 200, body: { ...updated, id: "other" } }
  })
})

test("a matching PATCH needs navigation to confirm the new path", posix, async (t) => {
  await expectUnconfirmed(t, (pane, updated) => ({ status: 200, body: updated }))
})

test("retired file panes block a rename before the filesystem write", posix, async (t) => {
  const f = await open(t)
  f.file.retiredAt = later
  await expectNoWrite(f)
})

for (const change of ["retired project", "revoked duplicate", "changed workspace"]) {
  test(
    "a " + change + " after the first pane update stops remaining rename writes",
    posix,
    async (t) => {
      const f = await open(t, {
        duplicate: true,
        reply(pane, updated) {
          Object.assign(pane, updated)
          if (change === "retired project") f.navigation.projects[0].retiredAt = later
          if (change === "revoked duplicate") f.panes.find((other) => other !== pane).blocked = true
          if (change === "changed workspace") f.navigation.workspaces[0].createdAt = later
          return { status: 200, body: updated }
        }
      })
      const receipt = await f.rename()
      assert.equal(receipt.create_status, "unconfirmed")
      assert.equal(receipt.ok, false)
      assert.equal(f.writes().length, 2)
      assert.equal(f.writes()[0], move)
      assert.ok(f.writes()[1].startsWith("PATCH "))
      await expectStaleSaveRefused(f)
    }
  )
}
