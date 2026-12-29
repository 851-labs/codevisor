import assert from "node:assert/strict"
import { hash } from "node:crypto"
import {
  linkSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

import { later } from "./delivery-fixture.mjs"
import { documentServer } from "./save-document-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const original = "café\n"
const changed = "changed\n"

test("Save updates only the registered file after its peer opens", posixOnly, async (t) => {
  const f = await openDocument(t)
  const peer = await openPreview(f.client, f.server)
  assert.notEqual(peer.document_id, f.request.key)
  await expectSaved(f, f.server.path, f.server.previewPath)
})

test("Save updates only the preview selected through Files", posixOnly, async (t) => {
  const f = await openDocument(t, "preview")
  await expectSaved(f, f.server.previewPath, f.server.path)
})

test("Save refuses a different machine at the same address", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.server.pages.get("/v1/info").machineId = "replacement"
  await expectNoWrite(f)
})

test("Save refuses a workspace recreated with the same ID", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.workspaces[0].createdAt = later
  await expectNoWrite(f)
})

test("Save refuses an archived workspace", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.workspaces[0].isArchived = true
  await expectNoWrite(f)
})

test("Save refuses a checkout whose root moved", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.checkouts[0].path = f.server.home
  await expectNoWrite(f)
})

test("Save refuses a retired checkout even when the file remains", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.checkouts[0].retiredAt = later
  await expectNoWrite(f)
})

test("Save refuses a checkout recreated at the same root", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.checkouts[0].createdAt = later
  await expectNoWrite(f)
})

test("Save refuses a file pane moved to another workspace", posixOnly, async (t) => {
  const f = await openDocument(t)
  const [workspace] = f.navigation.workspaces
  const other = { ...workspace, id: "other", handle: "other", mainSessionId: null }
  f.navigation.workspaces.push(other)
  f.file.workspaceId = other.id
  await expectNoWrite(f)
})

test("Save refuses a pane retargeted to a file with the same version", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.file.resourceId = f.server.previewPath
  await expectNoWrite(f)
})

test("Save refuses a closed file tab while its checkout is still open", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.navigation.panes = [f.chat]
  await expectNoWrite(f)
})

test("Save refuses a stale tab after its pane ID is reused", posixOnly, async (t) => {
  const f = await openDocument(t)
  f.file.createdAt = later
  await expectNoWrite(f)
})

test("Save refuses a symlink substituted after opening the file", posixOnly, async (t) => {
  const f = await openDocument(t)
  const { path, previewPath } = f.server
  unlinkSync(path)
  symlinkSync(previewPath, path)
  await expectNoWrite(f)
  assert.equal(readlinkSync(path), previewPath)
})

test("Save refuses a hard link added to the open file", posixOnly, async (t) => {
  const f = await openDocument(t)
  const alias = join(f.server.root, "alias.txt")
  linkSync(f.server.path, alias)
  await expectNoWrite(f)
  assert.equal(lstatSync(f.server.path).ino, lstatSync(alias).ino)
  assert.equal(readFileSync(alias, "utf8"), original)
})

test("Save refuses a forged document key with valid syntax", posixOnly, async (t) => {
  const f = await openDocument(t)
  const { key } = f.request
  f.request.key = key.slice(0, -1) + (key.endsWith("1") ? "2" : "1")
  await expectNoWrite(f)
})

test("Save refuses a valid key issued for the other open file", posixOnly, async (t) => {
  const f = await openDocument(t)
  const peer = await openPreview(f.client, f.server)
  assert.equal(peer.document_version, f.request.version)
  assert.notEqual(peer.document_id, f.request.key)
  f.request.key = peer.document_id
  await expectNoWrite(f)
})

test("a shared checkout cannot replace a preview's closed source pane", posixOnly, async (t) => {
  const f = await openDocument(t, "preview")
  f.navigation.panes = [f.file]
  await expectNoWrite(f)
})

test("Save refuses a preview whose source pane was recreated", posixOnly, async (t) => {
  const f = await openDocument(t, "preview")
  f.chat.createdAt = later
  await expectNoWrite(f)
})

async function openDocument(t, kind = "file") {
  const server = await documentServer(t, { content: original, previewContent: original })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())

  let page
  if (kind === "preview") page = await openPreview(client, server)
  else page = await openWritable(client, server.tab)

  const request = {
    route: page.route,
    key: page.document_id,
    version: page.document_version,
    ticket: "save-1",
    text: changed
  }
  const navigation = server.pages.get("/v1/navigation")
  const file = navigation.panes.find((pane) => pane.paneType === "file")
  const chat = navigation.panes.find((pane) => pane.paneType === "chat")
  return { server, client, request, navigation, file, chat }
}

async function openPreview(client, server) {
  const folder = await client.open(server.folder)
  const entry = folder.entries.find((item) => item.title === basename(server.previewPath))
  assert.match(entry.id, /^preview:\d+$/)
  return openWritable(client, entry.id)
}

async function openWritable(client, route, expected = original) {
  const page = await client.open(route)
  assert.equal(page.route, route)
  assert.equal(page.document_save, true)
  assert.match(page.document_id, /^document:\d+$/)
  assert.equal(page.document_version, hash("sha256", expected))
  return page
}

async function expectSaved({ client, server, request }, path, other) {
  const { key, ticket, version } = request
  const reply = await client.saveDocument(request)
  assert.equal(reply.route, "@save-document")
  assert.equal(reply.ok, true)
  assert.equal(reply.key, key)
  assert.equal(reply.ticket, ticket)
  assert.equal(reply.document_version, hash("sha256", changed))
  assert.deepEqual(server.puts, [{ path, content: changed, version }])
  assert.equal(readFileSync(path, "utf8"), changed)
  assert.equal(readFileSync(other, "utf8"), original)
}

async function expectNoWrite({ client, server, request }) {
  const reply = await client.saveDocument(request)
  assert.equal(reply.route, "@save-document")
  assert.equal(reply.ok, false)
  assert.deepEqual(server.puts, [])
  assert.equal(readFileSync(server.path, "utf8"), original)
  assert.equal(readFileSync(server.previewPath, "utf8"), original)
}

test(
  "two stale submissions cannot authorize a replacement with identical bytes",
  posixOnly,
  async (t) => {
    const f = await openDocument(t)
    const path = f.server.path
    renameSync(path, path + ".old")
    writeFileSync(path, original, { flag: "wx" })
    await expectNoWrite(f)
    f.request.ticket = "save-again"
    await expectNoWrite(f)
    assert.equal(readFileSync(path, "utf8"), original)
  }
)

test(
  "an Inspector link remains bound to its checkout even when another takes over a nested folder",
  posixOnly,
  async (t) => {
    const server = await documentServer(t, { markdown: true, content: "[Check](Docs/check.txt)" })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const source = await openWritable(client, server.tab, "[Check](Docs/check.txt)")
    const page = await openWritable(client, source.links[0].tab.id, "Nested file\n")
    const request = {
      route: page.route,
      key: page.document_id,
      version: page.document_version,
      ticket: "save-3",
      text: changed
    }
    const navigation = server.pages.get("/v1/navigation")
    navigation.checkouts.push({
      ...navigation.checkouts[0],
      id: "nested",
      path: join(server.root, "Docs")
    })
    const receipt = await client.saveDocument(request)
    assert.equal(receipt.ok, false)
    assert.deepEqual(server.puts, [])
    assert.equal(readFileSync(join(server.root, "Docs/check.txt"), "utf8"), "Nested file\n")
  }
)

test(
  "two open file routes can save a shared buffer in turn, against the last confirmed version",
  posixOnly,
  async (t) => {
    const server = await documentServer(t, { content: original })
    const navigation = server.pages.get("/v1/navigation")
    const file = navigation.panes.find((p) => p.paneType === "file")
    navigation.panes.push({ ...file, id: "another" })
    const client = await managedClient(server.home, "interactive")
    t.after(() => client.close())
    const first = await openWritable(client, server.tab)
    const other = await openWritable(client, "file:another")
    assert.equal(first.document_id, other.document_id)
    const request = {
      route: first.route,
      key: first.document_id,
      version: first.document_version,
      ticket: "save-4",
      text: "First"
    }
    const ack = await client.saveDocument(request)
    assert.equal(ack.ok, true)
    const second = await client.saveDocument({
      ...request,
      route: other.route,
      version: ack.document_version,
      ticket: "save-5",
      text: "Second"
    })
    assert.equal(second.ok, true)
    assert.equal(readFileSync(server.path, "utf8"), "Second")
    assert.equal(server.puts.length, 2)
  }
)
