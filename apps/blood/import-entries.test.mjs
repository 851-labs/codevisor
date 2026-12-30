import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { buffer } from "node:stream/consumers"
import { describe, test } from "node:test"

import { createEntries } from "./create-entry.mjs"
import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { importUpload } from "./import-upload.mjs"
import { Inspector } from "./inspector.mjs"
import { canImportFolders } from "./recycle.mjs"
import { entries, target } from "./trash-fixture.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

function fixture(t, options = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-import-entries-")))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, "checkout")
  const source = join(base, "note.md")
  mkdirSync(root)
  writeFileSync(source, "note")

  const info = { id: "local", kind: "local" }
  const { navigation } = chat(root)
  const { routes, workspaces } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const tree = workspaces[0].home.folder
  const get = t.mock.fn(() => navigation)
  const upload = t.mock.fn(copy)
  const write = t.mock.fn((_method, _path, { path }) => {
    mkdirSync(path)
    return { path }
  })
  const edits = createEntries({
    inspector,
    info,
    routes,
    get,
    write,
    upload,
    verifyTab,
    ...options
  })
  function list(id = tree, path = root) {
    inspector.request(id, routes)
    const reply = inspector.reply(id, { path, entries: entries(path) })
    edits.offer(id, reply)
    return reply
  }

  const destination = { root: tree, parent: tree, key: list().create_key }
  const input = { ...destination, ticket: 1, paths: [source] }
  const folder = { ...destination, ticket: 2, name: "docs", folder: true }
  return {
    ...edits,
    base,
    root,
    source,
    input,
    folder,
    list,
    navigation,
    routes,
    get,
    upload,
    write
  }
}

async function copy({ path, handle, verify }) {
  if (!(await verify())) throw new Error("Changed")
  if (handle) writeFileSync(path, await handle.readFile(), { flag: "wx" })
  else mkdirSync(path)
  if (!(await verify())) throw new Error("Changed")
  return path
}

function result(status, count = 0, ticket = 1) {
  return { route: "@import-entries", ticket, ok: status === "imported", status, count }
}

function claim(f, path) {
  f.navigation.checkouts.push({ ...f.navigation.checkouts[0], id: "other", path })
}

describe("Finder imports under a verified checkout", { skip: !canImportFolders }, () => {
  test("keepBoth receipts carry nested copies, dotfiles and empty folders through the real uploader", async (t) => {
    const upload = importUpload({ port: 1234 }, new AbortController(), () => true)
    const f = fixture(t, { upload })
    const selected = join(f.base, "folder.ext")
    const original = join(f.root, "folder.ext")
    const actual = original + " 2"
    const file = join(f.root, "note.md")
    mkdirSync(original)
    writeFileSync(file, "keep")
    mkdirSync(join(selected, "empty"), { recursive: true })
    writeFileSync(join(selected, ".env"), "☕")
    writeFileSync(join(selected, ".DS_Store"), "skip")
    mkdirSync(join(selected, ".git"))

    const copies = new Map([
      [original, actual],
      [file, join(f.root, "note 2.md")]
    ])
    t.mock.method(globalThis, "fetch", async (url, { method, body }) => {
      const query = new URL(url).searchParams
      if (method === "GET") return new Response(readFileSync(query.get("path")))
      let path
      if (method === "POST") {
        const request = JSON.parse(body)
        assert.equal(request.conflict, "keepBoth")
        path = copies.get(request.path) ?? request.path
        mkdirSync(path)
      } else {
        assert.equal(query.get("conflict"), "keepBoth")
        path = copies.get(query.get("path")) ?? query.get("path")
        writeFileSync(path, await buffer(body), { flag: "wx" })
      }
      return Response.json({ path }, { status: 201 })
    })

    const input = { ...f.input, paths: [selected, f.source] }
    assert.deepEqual(await f.importEntries(input), result("imported", 4))
    assert.deepEqual(readdirSync(original), [])
    assert.deepEqual(readdirSync(join(actual, "empty")), [])
    assert.equal(readFileSync(join(actual, ".env"), "utf8"), "☕")
    assert.equal(readFileSync(file, "utf8"), "keep")
    assert.equal(readFileSync(copies.get(file), "utf8"), "note")
    assert.equal(f.write.mock.callCount(), 0)
    assert.deepEqual(await f.importEntries({ ...input, ticket: 2 }), result("changed", 0, 2))
  })

  test("only exact requests with the reader's own listing and both write capabilities can import", async (t) => {
    const f = fixture(t)
    for (const options of [{ upload: undefined }, { write: undefined }]) {
      const other = fixture(t, options)
      assert.deepEqual(await other.importEntries(other.input), result("blocked"))
      assert.equal(other.get.mock.callCount(), 0)
    }
    for (const changes of [
      { name: f.source },
      { paths: f.source },
      { root: f.root },
      { [Symbol()]: 1 }
    ])
      assert.deepEqual(await f.importEntries({ ...f.input, ...changes }), result("blocked"))
    for (const input of [null, Object.create(f.input), { ...f.input, ticket: f.source }])
      assert.deepEqual(await f.importEntries(input), result("blocked", 0, 0))
    for (const changes of [{ key: fixture(t).input.key }, { root: "tree:9" }, { parent: "tree:4" }])
      assert.deepEqual(await f.importEntries({ ...f.input, ...changes }), result("changed"))
    assert.equal(f.get.mock.callCount(), 0)
    assert.equal(f.upload.mock.callCount(), 0)
  })

  test("invalid selections, omissions and cancellation before dispatch keep the listing available", async (t) => {
    const f = fixture(t)
    const link = join(f.base, "link")
    symlinkSync(f.source, link)
    const large = join(f.base, "large")
    writeFileSync(large, "")
    truncateSync(large, 500 * 1024 * 1024 + 1)
    const getter = t.mock.fn(() => f.source)
    const accessor = Object.defineProperty([], 0, { get: getter })
    for (const paths of [
      [],
      [1],
      Array(1),
      accessor,
      Object.assign([f.source], { extra: true }),
      Array(65).fill(f.source),
      ["relative"],
      [f.base],
      [link],
      [large],
      [f.source, f.source]
    ])
      assert.deepEqual(await f.importEntries({ ...f.input, paths }), result("invalid"))
    assert.equal(getter.mock.callCount(), 0)
    const ignored = join(f.base, ".git")
    mkdirSync(ignored)
    assert.deepEqual(await f.importEntries({ ...f.input, paths: [ignored] }), result("empty"))
    assert.deepEqual(await f.importEntries(f.input, () => true), result("cancelled"))
    assert.equal(f.upload.mock.callCount(), 0)
    assert.deepEqual(await f.importEntries(f.input), result("imported", 1))
  })

  test("nested destinations preserve input snapshots and close handles after success", async (t) => {
    const f = fixture(t)
    const docs = join(f.root, "docs")
    mkdirSync(docs)
    const parent = target(f.list(), "docs").id
    const input = { ...f.input, parent, key: f.list(parent, docs).create_key }
    const pending = f.importEntries(input)
    input.paths[0] = f.root
    input.ticket = 22
    input.parent = f.input.parent
    assert.deepEqual(await pending, result("imported", 1))
    assert.equal(readFileSync(join(docs, "note.md"), "utf8"), "note")
    const [item] = f.upload.mock.calls[0].arguments
    assert.equal(item.handle.fd, -1)
    assert.equal(await item.verify(), false)
  })

  test("an in-flight import excludes overlapping edits and remembers its ticket after a lost receipt", async (t) => {
    const f = fixture(t)
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    f.upload.mock.mockImplementation(async (item) => {
      started.resolve(item)
      await gate.promise
      throw new Error(f.source)
    })
    const pending = f.importEntries(f.input)
    assert.deepEqual(await f.importEntries({ ...f.input, ticket: 2 }), result("blocked", 0, 2))
    const item = await started.promise
    const listing = f.list()
    try {
      assert.equal((await f.create({ ...f.folder, key: listing.create_key })).status, "blocked")
      assert.equal(await item.verify(), false)
    } finally {
      gate.resolve()
    }
    assert.deepEqual(await pending, result("unconfirmed"))
    assert.equal(item.handle.fd, -1)
    const fresh = { ...f.input, key: listing.create_key }
    assert.deepEqual(await f.importEntries(fresh), result("blocked"))
    assert.equal((await f.create({ ...f.folder, key: fresh.key, ticket: 1 })).status, "blocked")
    assert.equal(f.upload.mock.callCount(), 1)
    assert.equal((await f.create({ ...f.folder, key: fresh.key })).status, "created")
  })

  test("an active create prevents import and a dispatched create ticket cannot transfer", async (t) => {
    const f = fixture(t)
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    f.write.mock.mockImplementation(() => {
      started.resolve()
      return gate.promise
    })
    const pending = f.create(f.folder)
    await started.promise
    try {
      assert.deepEqual(await f.importEntries(f.input), result("blocked"))
    } finally {
      gate.resolve(undefined)
    }
    assert.equal((await pending).status, "unconfirmed")
    assert.deepEqual(await f.importEntries({ ...f.input, ticket: 2 }), result("blocked", 0, 2))
    assert.equal(f.upload.mock.callCount(), 0)
  })

  test("a failed transfer consumes its key even without a receipt and never retries", async (t) => {
    const f = fixture(t)
    f.upload.mock.mockImplementationOnce(() => {
      throw new Error(f.source)
    })
    assert.deepEqual(await f.importEntries(f.input), result("unconfirmed"))
    const retry = { ...f.input, ticket: 2 }
    assert.deepEqual(await f.importEntries(retry), result("changed", 0, 2))
    assert.equal(f.upload.mock.callCount(), 1)
    assert.deepEqual(
      await f.importEntries({ ...retry, key: f.list().create_key }),
      result("imported", 1, 2)
    )
  })

  test("stale offers and nested claims on requested or possible numbered paths block transfer", async (t) => {
    for (const change of [
      (f) => f.list(),
      (f) => f.routes.delete(sessionId),
      (f) => {
        f.navigation.panes[0].createdAt = later
      },
      (f) => {
        renameSync(f.root, join(f.base, "moved"))
        mkdirSync(f.root)
      },
      (f) => claim(f, join(f.root, "note.md")),
      (f) => {
        writeFileSync(join(f.root, "note.md"), "keep")
        claim(f, join(f.root, "note 2.md"))
      }
    ]) {
      const f = fixture(t)
      change(f)
      assert.deepEqual(await f.importEntries(f.input), result("changed"))
      assert.equal(f.upload.mock.callCount(), 0)
    }
    const f = fixture(t)
    claim(f, join(f.root, "unrelated"))
    assert.deepEqual(await f.importEntries(f.input), result("imported", 1))
  })

  test("an already claimed later root prevents an avoidable partial import", async (t) => {
    const f = fixture(t)
    const second = join(f.base, "other")
    mkdirSync(second)
    claim(f, join(f.root, "other", "nested"))
    const input = { ...f.input, paths: [f.source, second] }
    assert.deepEqual(await f.importEntries(input), result("changed"))
    assert.deepEqual(readdirSync(f.root), [])
    assert.equal(f.upload.mock.callCount(), 0)
  })

  test("both verification gates reject a changed source, owner, listing, cancellation or stop", async (t) => {
    for (const after of [false, true]) {
      for (const change of ["source", "owner", "listing", "cancel", "stop"]) {
        let stop = false
        let cancel = false
        const f = fixture(t, { stopped: () => stop })
        const verified = []
        f.upload.mock.mockImplementation(async (item) => {
          if (after) {
            verified.push(await item.verify())
            writeFileSync(item.path, "note", { flag: "wx" })
          }
          if (change === "source") writeFileSync(f.source, "changed")
          if (change === "owner") claim(f, item.path)
          if (change === "listing") f.list()
          if (change === "cancel") cancel = true
          if (change === "stop") stop = true
          verified.push(await item.verify())
          throw new Error(f.source)
        })
        assert.deepEqual(await f.importEntries(f.input, () => cancel), result("unconfirmed"))
        assert.deepEqual(verified, after ? [true, false] : [false])
        assert.equal(f.upload.mock.calls[0].arguments[0].handle.fd, -1)
      }
    }
  })

  test("the actual numbered folder must still belong to the workspace after upload", async (t) => {
    const f = fixture(t)
    const tree = join(f.base, "tree")
    mkdirSync(tree)
    writeFileSync(join(tree, "child"), "data")
    mkdirSync(join(f.root, "tree"))
    f.upload.mock.mockImplementation(async (item) => {
      const path = await copy({ ...item, path: item.path + " 2" })
      claim(f, join(path, "child"))
      return path
    })
    assert.deepEqual(await f.importEntries({ ...f.input, paths: [tree] }), result("unconfirmed"))
    assert.equal(f.upload.mock.callCount(), 1)
  })

  test("a replaced imported folder cannot receive descendants even at the same path", async (t) => {
    const f = fixture(t)
    const tree = join(f.base, "tree")
    mkdirSync(tree)
    writeFileSync(join(tree, "child"), "data")
    const verified = []
    f.upload.mock.mockImplementationOnce(copy)
    f.upload.mock.mockImplementation(async (item) => {
      const folder = dirname(item.path)
      renameSync(folder, join(f.base, "old"))
      mkdirSync(folder)
      verified.push(await item.verify())
      throw new Error("Changed")
    })
    assert.deepEqual(await f.importEntries({ ...f.input, paths: [tree] }), result("unconfirmed", 1))
    assert.deepEqual(verified, [false])
    assert.deepEqual(readdirSync(join(f.root, "tree")), [])
  })

  test("partial imports count confirmed entries only and never continue after an uncertain write", async (t) => {
    const f = fixture(t)
    const next = join(f.base, "second")
    const last = join(f.base, "third")
    writeFileSync(next, "next")
    writeFileSync(last, "last")
    f.upload.mock.mockImplementationOnce(copy)
    f.upload.mock.mockImplementation(async (item) => {
      const path = await copy(item)
      f.navigation.checkouts[0].worktreeName = "changed"
      return path
    })
    const input = { ...f.input, paths: [f.source, next, last] }
    assert.deepEqual(await f.importEntries(input), result("unconfirmed", 1))
    assert.equal(f.upload.mock.callCount(), 2)
    assert.deepEqual(readdirSync(f.root).toSorted(), ["note.md", "second"])
  })

  test("a pending import reserves its folder against rename but leaves siblings available", async (t) => {
    const f = fixture(t)
    const docs = join(f.root, "docs")
    mkdirSync(docs)
    const root = f.list()
    const { id, key } = target(root, "docs")
    const input = { ...f.input, parent: id, key: f.list(id, docs).create_key }
    const rename = { root: f.input.root, parent: f.input.parent, id, key, name: "new", ticket: 2 }
    const started = Promise.withResolvers()
    const gate = Promise.withResolvers()
    f.upload.mock.mockImplementation(async (item) => {
      started.resolve()
      await gate.promise
      return copy(item)
    })

    const pending = f.importEntries(input)
    await Promise.race([started.promise, pending])
    try {
      assert.equal((await f.rename(rename)).status, "blocked")
      const sibling = { ...f.folder, key, name: "sibling" }
      assert.equal((await f.create({ ...sibling, ticket: 1 })).status, "blocked")
      assert.equal((await f.create(sibling)).status, "created")
    } finally {
      gate.resolve()
    }
    assert.deepEqual(await pending, result("imported", 1))
    assert.equal((await f.rename({ ...rename, ticket: 1 })).status, "blocked")
    assert.equal(readFileSync(join(docs, "note.md"), "utf8"), "note")
  })

  test("stopping during navigation cancels before upload and releases the reservation", async (t) => {
    let stopped = false
    const f = fixture(t, { stopped: () => stopped })
    f.get.mock.mockImplementationOnce(() => {
      stopped = true
      return f.navigation
    })
    assert.deepEqual(await f.importEntries(f.input), result("cancelled"))
    assert.equal(f.upload.mock.callCount(), 0)
    stopped = false
    assert.deepEqual(await f.importEntries(f.input), result("imported", 1))
  })

  test("a receipt outside the requested keepBoth family cannot redirect a directory's children", async (t) => {
    const f = fixture(t)
    const source = join(f.base, "folder")
    mkdirSync(source)
    writeFileSync(join(source, "child"), "data")
    const outside = join(f.base, "folder 2")
    mkdirSync(outside)
    f.upload.mock.mockImplementationOnce(() => outside)
    assert.deepEqual(await f.importEntries({ ...f.input, paths: [source] }), result("unconfirmed"))
    assert.equal(f.upload.mock.callCount(), 1)
    assert.deepEqual(readdirSync(outside), [])
  })
})
