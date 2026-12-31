import assert from "node:assert/strict"
import { hash, randomUUID } from "node:crypto"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { exampleTree } from "./remote-tree-fixture.mjs"

async function browsing(t) {
  const f = await activeOffice(t)
  const tree = exampleTree(f.data)
  const row = f.room.snapshot().workspaces[0]
  const root = row.home.folder
  assert.match(root, /^@folder:/)
  const listed = await f.relay(root)
  assert.equal(listed.ok, true)
  assert.deepEqual(
    listed.entries.map((r) => r.title),
    ["Sources", "plaza.jpg", "README.md"]
  )
  return {
    ...f,
    ...tree,
    handle: root,
    listed,
    folder: listed.entries[0].id,
    preview: listed.entries[2].id
  }
}

test(
  "a remote workspace exposes the verified tree, expands folders and opens text on its original machine",
  mac,
  async (t) => {
    const f = await browsing(t)
    assert.equal(f.listed.entries[1].unsupported, true)
    assert.equal(f.listed.entries[1].raster, undefined)
    const page = await f.relay(f.folder)
    assert.ok(page.ok)
    const [file] = page.entries
    assert.equal(file.title, "hello.ts")
    assert.equal(file.kind, "file")
    assert.match(file.id, /^@source:/)
    const preview = await f.relay(file.id)
    assert.match(preview.document_id, /^document:[0-9]+$/)
    assert.deepEqual(preview, {
      document_id: preview.document_id,
      document_version: hash("sha256", f.text),
      document_save: true,
      document_writable: true,
      route: file.id,
      ok: true,
      document: f.text.trimEnd() + "\n"
    })
    const refreshed = await f.relay(f.handle)
    assert.deepEqual(refreshed.entries, f.listed.entries)
    assert.doesNotMatch(JSON.stringify([f.listed, page]), /\/srv|studio\/project|preview:|tree:/)
    assert.ok(f.calls.some((path) => path.startsWith("fs/document?path=%2Fsrv%2Fa+studio")))
    assert.equal(f.data.log.length, 2)
    assert.deepEqual(f.local, [])
  }
)

test(
  "removing a directory revokes the old document and reinserting it offers a fresh address",
  mac,
  async (t) => {
    const f = await browsing(t)
    const [file] = (await f.relay(f.folder)).entries
    f.listings.set(f.root, [f.readme])
    assert.equal((await f.relay(f.handle)).entries.length, 1)
    assert.equal((await f.relay(file.id)).ok, false)
    f.listings.set(f.root, f.entries)
    const fresh = await f.relay(f.handle)
    assert.notEqual(fresh.entries[0].id, f.folder)
    assert.equal((await f.relay(f.folder)).ok, false)
    assert.equal((await f.relay(f.preview)).ok, true)
  }
)

test("only safe, unique direct children are offered for remote navigation", mac, async (t) => {
  const f = await browsing(t)
  f.entries.push(
    f.file(".."),
    f.file(" .secrets"),
    f.file("a/b"),
    f.file(".GIT"),
    { ...f.file("remote"), isSymbolicLink: true },
    { ...f.file("fake"), path: "/elsewhere/fake" },
    f.file("readme.md"),
    { ...f.file("Folder"), isDirectory: true, isSymbolicLink: undefined }
  )
  const listed = await f.relay(f.handle)
  assert.deepEqual(
    listed.entries.map((e) => e.title),
    ["Sources", "plaza.jpg"]
  )
  const before = f.calls.length
  for (const token of [
    f.preview,
    listed.entries[1].id,
    "@source:" + randomUUID(),
    "@folder:" + randomUUID()
  ]) {
    assert.equal((await f.relay(token)).ok, false)
  }
  assert.equal(f.calls.length, before)
  assert.deepEqual(f.local, [])
})

test("a symlink replacement in any ancestor blocks remote descent and preview", mac, async (t) => {
  const f = await browsing(t)
  const [file] = (await f.relay(f.folder)).entries
  f.dir.isSymbolicLink = true
  f.calls.length = 0
  assert.equal((await f.relay(file.id)).ok, false)
  assert.equal((await f.relay(f.folder)).ok, false)
  assert.equal(f.calls.length, 2)
  assert.ok(f.calls.every((path) => path.startsWith("fs/entries") && !path.includes("Sources")))
  f.dir.isSymbolicLink = false
  f.hooks.document = () => {
    f.src.isSymbolicLink = true
  }
  const denied = await f.relay(file.id)
  assert.equal(denied.ok, false)
  assert.equal(denied.document, undefined)
})

test("a moved checkout and late file replies cannot expose an old preview", mac, async (t) => {
  const f = await browsing(t)
  const original = f.nav.checkouts[0].path
  f.nav.checkouts[0].path = "/another"
  const before = f.calls.length
  assert.equal((await f.relay(f.preview)).ok, false)
  assert.equal(f.calls.length, before)
  f.nav.checkouts[0].path = original
  f.hooks.document = () => {
    f.nav.workspaces = []
  }
  const gone = await f.relay(f.preview)
  assert.equal(gone.ok, false)
  assert.equal(gone.document, undefined)
  assert.deepEqual(f.local, [])
})

test(
  "remote text preview requires matching canonical path, byte count, version and safe contents",
  mac,
  async (t) => {
    const f = await browsing(t)
    for (const change of [
      { size: 15 },
      { version: "0".repeat(64) },
      { path: f.src.path },
      { content: null }
    ]) {
      f.hooks.document = (result) => Object.assign(result, change)
      assert.equal((await f.relay(f.preview)).ok, false)
    }
    delete f.hooks.document
    for (const text of ["%PDF-data", "bad\0bytes", "t".repeat(131073), "word\n".repeat(2048)]) {
      f.documents.set(f.readme.path, text)
      assert.equal((await f.relay(f.preview)).ok, false)
    }
    f.documents.set(f.readme.path, "Å湖🌆\r\n")
    assert.equal((await f.relay(f.preview)).document, "Å湖🌆\n")
    assert.equal(f.data.log.length, 2)
  }
)

test("the room file transport accepts canonical reads and only the matching document PUT", () => {
  for (const path of [
    "fs/document?path=%2Fexample",
    "fs/entries?path=%2Fexample&showHidden=true"
  ]) {
    assert.equal(remoteRoute(path, "GET"), true)
    assert.equal(remoteRoute(path, "PUT"), path.startsWith("fs/document?"))
    assert.equal(remoteRoute(path, "DELETE"), false)
  }
  for (const path of [
    "fs/entries?path=%2F&showHidden=true",
    "fs/document?path=%2Fa%2F..%2Fb",
    "fs/entries?path=home&showHidden=true",
    "fs/document?path=%2Fa&path=%2Fb",
    "fs/document?path=%2Fa%00",
    "fs/document?other=1&path=%2Fhome",
    "fs/document?path=%2Fa%5Cb",
    "fs/document?path=/a"
  ]) {
    assert.equal(remoteRoute(path, "GET"), false)
    assert.equal(remoteRoute(path, "PUT"), false)
  }
})
