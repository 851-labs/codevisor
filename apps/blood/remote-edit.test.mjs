import assert from "node:assert/strict"
import { hash, randomUUID } from "node:crypto"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleTree } from "./remote-tree-fixture.mjs"

function request(preview, text, fields = {}) {
  return (
    "@save-document:" +
    JSON.stringify({
      ticket: randomUUID(),
      route: preview.route,
      key: preview.document_id,
      version: preview.document_version,
      text,
      ...fields
    })
  )
}

async function setup(t) {
  const f = await activeOffice(t)
  const files = exampleTree(f.data)
  const root = f.room.snapshot().workspaces[0].home.folder
  const page = await f.relay(root)
  const directory = page.entries[0].id
  const route = (await f.relay(directory)).entries[0].id
  const open = () => f.relay(route)
  const readme = () => f.relay(page.entries[2].id)
  return {
    ...f,
    ...files,
    open,
    readme,
    request,
    directory,
    save: (...args) => f.relay(request(...args))
  }
}

test(
  "editing a remote file writes the verified version to that machine and verifies readback",
  mac,
  async (t) => {
    const f = await setup(t)
    f.documents.set(f.src.path, "\uFEFFlet count = 1\r\n")
    const old = await f.open()
    const other = await f.readme()
    assert.equal(old.document, "let count = 1\n")
    assert.equal(old.document_save, true)
    assert.notEqual(old.document_id, other.document_id)
    const text = "const title = '雪🌍'\n"
    const ticket = randomUUID()
    const result = await f.save(old, text, { ticket })
    const content = "\uFEFFconst title = '雪🌍'\r\n"
    assert.deepEqual(result, {
      route: "@save-document",
      ok: true,
      key: old.document_id,
      ticket,
      document_version: hash("sha256", content),
      document_save: true,
      document_writable: true
    })
    assert.deepEqual(f.writes, [
      {
        route: "fs/document?" + new URLSearchParams({ path: f.src.path }),
        body: { content, version: old.document_version }
      }
    ])
    assert.equal(f.documents.get(f.src.path), content)
    const fresh = await f.open()
    assert.equal(fresh.document_id, old.document_id)
    assert.equal(fresh.document, text)
    assert.equal((await f.save(old, text, { ticket })).ok, false)
    assert.equal((await f.save(fresh, "")).ok, true)
    assert.equal(f.documents.get(f.src.path), "\uFEFF")
    assert.equal(f.writes.length, 2)
    assert.deepEqual(f.local, [])
    assert.equal(f.pair.errors.length, 0)
  }
)

test(
  "neither a local reader command nor a different document or room can use a remote save receipt",
  mac,
  async (t) => {
    const f = await setup(t)
    const old = await f.open()
    const other = await f.readme()
    const text = "other"
    const line = f.request(old, text)
    assert.equal((await f.next(line)).ok, false)
    assert.equal((await f.next("@peer:" + randomUUID() + ":" + line)).ok, false)
    for (const fields of [
      { route: other.route },
      { key: other.document_id },
      { route: "file:notes" },
      { route: "@source:" + randomUUID() },
      { path: f.src.path },
      { version: other.document_version },
      { ticket: "" },
      { text: "%PDF-fake" },
      { text: "a\r\n" },
      { text: "a\0" },
      { text: "a".repeat(131073) }
    ])
      assert.equal((await f.save(old, text, fields)).ok, false)
    assert.deepEqual(f.writes, [])
    assert.equal(f.documents.get(f.src.path), f.text)
    assert.deepEqual(f.local, [])
  }
)

test(
  "a concurrent change is returned for review and no stale save can overwrite it",
  mac,
  async (t) => {
    const f = await setup(t)
    const first = await f.open()
    f.documents.set(f.src.path, "server\n")
    const conflict = await f.save(first, "draft")
    assert.equal(conflict.reason, "conflict")
    assert.equal(conflict.document, "server\n")
    assert.equal(conflict.document_version, hash("sha256", "server\n"))
    assert.equal((await f.save(first, "draft")).ok, false)
    assert.equal(f.writes.length, 0)
    const latest = { ...first, document_version: conflict.document_version }
    f.hooks.write = () => {
      f.documents.set(f.src.path, "newer\n")
    }
    const race = await f.save(latest, "draft")
    assert.equal(race.reason, "conflict")
    assert.equal(race.document, "newer\n")
    assert.equal(f.writes.length, 1)
    delete f.hooks.write
    assert.equal(
      (await f.save({ ...latest, document_version: race.document_version }, "merged")).ok,
      true
    )
    assert.equal(f.documents.get(f.src.path), "merged")
  }
)

test(
  "files that cannot be rewritten losslessly are previewed without overwrite access",
  mac,
  async (t) => {
    const f = await setup(t)
    for (const update of [{ writable: false, reason: "restricted" }, { reason: "locked" }]) {
      f.hooks.document = (result) => Object.assign(result, update)
      const page = await f.open()
      assert.ok(page.ok)
      assert.equal(page.document_save, undefined)
      assert.equal((await f.save(page, "draft")).ok, false)
    }
    delete f.hooks.document
    f.documents.set(f.src.path, "one\ntwo\r\n")
    const mixed = await f.open()
    assert.equal(mixed.document_save, undefined)
    assert.equal((await f.save(mixed, "draft")).ok, false)
    assert.deepEqual(f.writes, [])
  }
)

test(
  "moving a checkout or replacing an ancestor invalidates the editor's file lease",
  mac,
  async (t) => {
    const f = await setup(t)
    const first = await f.open()
    f.dir.isSymbolicLink = true
    assert.equal((await f.save(first, "draft")).reason, "rejected")
    f.dir.isSymbolicLink = false
    f.nav.checkouts[0].path = "/srv/wrong"
    assert.equal((await f.save(first, "draft")).reason, "rejected")
    assert.deepEqual(f.writes, [])
  }
)

test("a removed entry revokes an open handle even if the same path comes back", mac, async (t) => {
  const f = await setup(t)
  const first = await f.open()
  f.listings.set(f.dir.path, [])
  assert.deepEqual((await f.relay(f.directory)).entries, [])
  f.listings.set(f.dir.path, [f.src])
  const id = (await f.relay(f.directory)).entries[0].id
  const next = await f.relay(id)
  assert.notEqual(next.document_id, first.document_id)
  assert.equal((await f.save(first, "draft")).ok, false)
  assert.deepEqual(f.writes, [])
})

test(
  "a faulty receipt or changed checkout after a remote PUT never confirms a save",
  mac,
  async (t) => {
    const f = await setup(t)
    const first = await f.open()
    f.hooks.saved = (reply) => {
      reply.value.version = "0".repeat(64)
    }
    assert.equal((await f.save(first, "draft")).reason, "unconfirmed")
    assert.equal(f.writes.length, 1)
    const second = await f.open()
    f.hooks.saved = () => {
      f.documents.set(f.src.path, "different")
    }
    assert.equal((await f.save(second, "draft 2")).reason, "unconfirmed")
    assert.equal(f.writes.length, 2)
    const third = await f.open()
    f.hooks.saved = () => {
      f.nav.checkouts[0].path = "/srv/replaced"
    }
    assert.equal((await f.save(third, "draft 3")).reason, "unconfirmed")
    assert.equal(f.writes.length, 3)
    assert.deepEqual(f.local, [])
  }
)
