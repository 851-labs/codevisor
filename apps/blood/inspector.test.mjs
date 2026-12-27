import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chatCheckout, Inspector } from "./inspector.mjs"

test("chat inspection stays with the selected registered checkout even with a different default", (t) => {
  const { root } = fixture(t)
  const checkout = { id: "branch", projectId: "p", serverId: "m", path: root, createdAt: "now" }
  const workspace = { projectId: "p", serverId: "m", defaultCheckoutId: "main" }
  const session = { cwd: root, checkoutId: "branch" }
  const resolve = (pane, registered = checkout) =>
    chatCheckout(pane, session, workspace, [registered])
  assert.equal(resolve({ checkoutId: "branch" }).root, root)
  assert.equal(resolve({ checkoutId: "main" }), undefined)
  for (const change of [{ serverId: "remote" }, { path: join(root, "next") }, { projectId: "q" }]) {
    assert.equal(resolve({}, { ...checkout, ...change }), undefined)
  }
})

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-files-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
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

test("Markdown link targets stay inert until selected and resolve beside the source", (t) => {
  const { root, files, routes, key } = fixture(t)
  const dir = join(root, "docs")
  mkdirSync(dir)
  const path = join(dir, "a.md")
  const content = "[note](note.txt#L3) [private](../private.txt) [web](https://example.org)"
  writeFileSync(path, content)
  const folder = files.reply(key, { path: root, entries: [entry(root, "docs", true)] }).entries[0]
  const tab = files.reply(folder.id, { path: dir, entries: [entry(dir, "a.md")] }).entries[0]
  const reply = files.reply(tab.id, { path, content })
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
