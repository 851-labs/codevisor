import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"

import { chatCheckout, Inspector } from "./inspector.mjs"

const version = "ab".repeat(32)

test("chat inspection stays with the selected registered checkout even with a different default", () => {
  const root = resolve("project")
  const checkout = { id: "branch", projectId: "p", serverId: "m", path: root, createdAt: "now" }
  const workspace = { projectId: "p", serverId: "m", defaultCheckoutId: "main" }
  const session = { cwd: root, checkoutId: "branch" }
  const pane = { checkoutId: "branch" }
  const other = { ...checkout, id: "main" }
  const select = (rows) => chatCheckout({}, session, workspace, rows)

  assert.equal(chatCheckout(pane, session, workspace, [checkout]).root, root)
  assert.equal(chatCheckout({ checkoutId: "main" }, session, workspace, [other]), undefined)
  for (const change of [{ checkoutId: "" }, { cwd: "" }]) {
    assert.equal(chatCheckout(pane, { ...session, ...change }, workspace, [checkout]), undefined)
  }

  for (const change of [
    { serverId: "remote" },
    { path: join(root, "next") },
    { projectId: "q" },
    { retiredAt: "retired" }
  ])
    assert.equal(select([{ ...checkout, ...change }]), undefined)

  assert.equal(chatCheckout({}, {}, workspace, [other]).checkout, "main")
  assert.equal(select([checkout, { ...other, retiredAt: "retired" }]).checkout, "branch")
  for (const conflict of [
    other,
    { ...checkout, path: join(root, "other") },
    { ...checkout, id: "BRANCH", retiredAt: "retired" }
  ])
    assert.equal(select([checkout, conflict]), undefined)
})

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-files-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return reader(root)
}

function reader(root = resolve("project")) {
  const route = {
    id: "chat",
    workspaceId: "ws",
    workspaceCreated: "ws-start",
    projectId: "p",
    serverId: "local",
    checkout: "branch",
    root,
    checkoutCreated: "start"
  }
  const routes = new Map([[route.id, route]])
  const home = { id: "chat" }
  const files = new Inspector([{ home, tabs: [] }], routes)
  return { root, files, routes, route, key: home.folder }
}

function entry(root, name, isDirectory = false) {
  return { name, path: join(root, name), isDirectory }
}

test("the file tree exposes only direct visible children and opaque actions", (t) => {
  const { root, files, routes, key } = fixture(t)
  assert.ok(key.startsWith("tree:"))
  assert.equal(files.request(key, routes), "fs/entries?" + new URLSearchParams({ path: root }))
  const reply = files.reply(key, {
    path: root,
    entries: [
      entry(root, "a.md"),
      entry(root, "src", true),
      entry(root, "../outside"),
      entry(root, ".secret"),
      entry(root, "src/file"),
      { ...entry(root, "link"), isSymbolicLink: true }
    ]
  })
  assert.deepEqual(
    reply.entries.map((e) => e.title),
    ["src", "a.md"]
  )
  assert.ok(!JSON.stringify(reply).includes(root))
  const [folder, file] = reply.entries
  mkdirSync(join(root, "src"))
  assert.match(files.request(folder.id, routes), /^fs\/entries\?/)
  writeFileSync(join(root, "a.md"), "opened")
  assert.match(files.request(file.id, routes), /^fs\/document\?/)
  assert.equal(
    files.reply(file.id, { path: join(root, "a.md"), content: "opened" }).document,
    "opened"
  )
  assert.throws(() => files.reply(key, { path: join(root, "src"), entries: [] }))
})

test("file actions expire with the verified checkout and reject redirected folders", (t) => {
  const { root, files, routes, key, route } = fixture(t)
  for (const name of ["root", "checkoutCreated", "workspaceCreated", "serverId", "projectId"]) {
    const changed = new Map([[route.id, { ...route, [name]: "changed" }]])
    assert.throws(() => files.request(key, changed))
  }
  assert.throws(() => files.request(key, new Map()))
  assert.throws(() => files.request("tree:unknown", routes))
  const folder = files.reply(key, { path: root, entries: [entry(root, "src", true)] }).entries[0]
  symlinkSync(root, join(root, "src"), process.platform === "win32" ? "junction" : "dir")
  assert.throws(() => files.request(folder.id, routes))
})

test("selecting an already open document reuses the same tab on its checkout", (t) => {
  const { root, routes, route } = fixture(t)
  const home = { id: "chat" }
  const file = { id: "file:f", kind: "file" }
  routes.set(file.id, { ...route, id: file.id, path: join(root, "a.md") })
  const files = new Inspector([{ home, tabs: [file] }], routes)
  assert.equal(home.folder, file.folder)
  const listing = files.reply(home.folder, { path: root, entries: [entry(root, "a.md")] })
  assert.equal(listing.entries[0].id, file.id)
})

test("tree, link and regular pane aliases keep a document ID across revisions", (t) => {
  const { root, files, key, route, routes } = fixture(t)
  const file = entry(root, "notes.txt")
  const value = { path: file.path, content: "first\r\n", version, writable: false, reason: root }
  writeFileSync(file.path, value.content)

  const [preview] = files.reply(key, { path: root, entries: [file] }).entries
  const [link] = files.links(route, [{ text: "[notes](notes.txt#L1)" }])
  assert.equal(link.tab.id, preview.id)
  const { document_id: id, ...reply } = files.reply(link.tab.id, value)
  assert.match(id, /^document:\d+$/)
  assert.deepEqual(reply, {
    route: preview.id,
    ok: true,
    document: "first\n",
    document_version: version,
    document_writable: false
  })

  const pane = { ...route, id: "file:notes", path: file.path, pane: "notes", createdAt: "later" }
  routes.set(pane.id, pane)
  files.register([{ tabs: [{ id: pane.id }] }], routes)
  const next = { path: file.path, content: "", version: "c".repeat(64), writable: true }
  assert.deepEqual(files.document(pane, next), {
    route: pane.id,
    ok: true,
    document: "",
    document_id: id,
    document_version: next.version,
    document_writable: true
  })
  assert.equal(files.reply(preview.id, value).document_id, id)
})

test("document identity is private to a reader, file path and checkout scope", () => {
  const { root, files, route } = reader()
  const pane = { ...route, id: "file:a", path: join(root, "same.txt") }
  const value = { content: "text", version, writable: true }
  const read = (inspector, node) =>
    inspector.document(node, { ...value, path: node.path }).document_id

  const id = read(files, pane)
  assert.match(id, /^document:\d+$/)
  assert.equal(read(files, { ...pane, id: "file:b", pane: "b", createdAt: "later" }), id)
  assert.notEqual(read(reader().files, pane), id)

  for (const change of [
    { path: join(root, "other.txt") },
    { root: dirname(root) },
    { serverId: "remote" },
    { projectId: "another" },
    { checkout: "main" },
    { checkoutCreated: "replacement" },
    { workspaceId: "other" },
    { workspaceCreated: "replacement" }
  ]) {
    const other = read(files, { ...pane, ...change })
    assert.match(other, /^document:\d+$/)
    assert.notEqual(other, id)
  }
})

test("legacy or malformed metadata leaves a verified preview unchanged", () => {
  const { root, files, route } = reader()
  const path = join(root, "private.txt")
  const pane = { ...route, id: "file:one", path }
  const value = { path, content: "text\r\n" }
  for (const fields of [
    {},
    { version },
    { writable: true },
    { version, writable: 1 },
    { version, writable: "false" },
    { version: [version], writable: true },
    { version: path, writable: true },
    { version: "v1", writable: true },
    { version: version.slice(1), writable: true },
    { version: version + "a", writable: true },
    { version: version.toUpperCase(), writable: true }
  ]) {
    assert.deepEqual(files.document(pane, { ...value, ...fields }), {
      route: pane.id,
      ok: true,
      document: "text\n"
    })
  }

  const complete = { ...value, version, writable: true }
  assert.throws(() => files.document(pane, { ...complete, path: join(root, "other.txt") }))
  assert.throws(() => files.document(pane, { ...complete, content: "a\0b" }))
})

test("Markdown link targets stay inert until selected and resolve beside the source", (t) => {
  const { root, files, routes, key } = fixture(t)
  const dir = join(root, "docs")
  mkdirSync(dir)
  const path = join(dir, "a.md")
  const content = "[note](note.txt#L3) [private](../private.txt) [web](https://example.org)"
  writeFileSync(path, content)
  const folder = files.reply(key, { path: root, entries: [entry(root, "docs", true)] }).entries[0]
  const tab = files.reply(folder.id, { path: dir, entries: [entry(dir, "a.md")] }).entries[0]
  const reply = files.reply(tab.id, { path, content, version, writable: false })
  assert.match(reply.document_id, /^document:\d+$/)
  assert.deepEqual(
    reply.links.map((link) => link.href),
    ["note.txt#L3"]
  )
  const [link] = reply.links
  assert.equal(link.tab.folder, key)
  assert.equal(link.line, 3)
  assert.throws(() => files.request(link.tab.id, routes))
  const sibling = join(dir, "note.txt")
  writeFileSync(sibling, "one\ntwo\nthree")
  assert.equal(
    files.request(link.tab.id, routes),
    "fs/document?" + new URLSearchParams({ path: sibling })
  )
  assert.throws(() => files.request(link.tab.id, new Map()))
  rmSync(sibling)
  symlinkSync(path, sibling)
  assert.throws(() => files.request(link.tab.id, routes))
})

test("workspace previews accept only verified inspector roots and retain no link targets or attachment IDs", (t) => {
  const { root, files, routes, key } = fixture(t)
  const links = "links:" + key
  const media = "media:" + key
  assert.equal(files.request(links, routes), "workspaces/ws/links?limit=60")
  assert.equal(files.request(media, routes), "workspaces/ws/media?limit=60")
  assert.throws(() => files.request(links, new Map()))
  const child = files.reply(key, { path: root, entries: [entry(root, "src", true)] }).entries[0]
  assert.throws(() => files.request("links:" + child.id, routes))
  assert.throws(() => files.request("links:tree:0/../ws", routes))
  const linkPage = files.reply(links, {
    links: [
      { title: "Documentation", url: "https://example.org/private?token=hidden" },
      { url: "file:///tmp/secret" },
      { url: "https://user:pass@example.org" }
    ]
  })
  assert.equal(linkPage.entries.length, 1)
  assert.equal(linkPage.entries[0].detail, "https://example.org")
  assert.ok(!JSON.stringify(linkPage).includes("private"))
  assert.equal(linkPage.truncated, true)
  const page = files.reply(media, {
    media: [
      { attachment: { name: "video.mp4", fileId: "hidden-id", mimeType: "video/mp4" } },
      { attachment: { name: "photo", mimeType: "image/png" } },
      { attachment: { name: "invalid", mimeType: "text/plain" } }
    ]
  })
  assert.deepEqual(
    page.entries.map((e) => e.kind),
    ["video", "image"]
  )
  assert.ok(!JSON.stringify(page).includes("hidden-id"))
  assert.throws(() => files.reply(media, { links: [] }))
})

test("gallery pages and directory listings report omission at the preview limit", (t) => {
  const { root, files, key } = fixture(t)
  const gallery = files.reply("links:" + key, {
    links: Array.from({ length: 75 }, (_, i) => ({ url: "https://example.org/" + i }))
  })
  assert.equal(gallery.entries.length, 60)
  assert.ok(gallery.truncated)
  const folder = files.reply(key, {
    path: root,
    entries: Array.from({ length: 269 }, (_, i) => entry(root, "item" + i))
  })
  assert.equal(folder.entries.length, 256)
  assert.equal(folder.entries[1].title, "item1")
  assert.ok(folder.truncated)
})
