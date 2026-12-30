import assert from "node:assert/strict"
import { hash } from "node:crypto"
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { createEntries } from "./create-entry.mjs"
import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { Inspector } from "./inspector.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

const route = "@create-entry"
const nestedName = ".config"

function fixture(t, options = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-create-")))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, "checkout")
  mkdirSync(root)
  const info = { id: "local", kind: "local" }
  const { navigation } = chat(root)
  options.setup?.(navigation, root)
  const { routes, workspaces } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const tree = (workspaces[0].home ?? workspaces[0].tabs[0]).folder
  const writes = []
  const reads = []
  function get(path) {
    reads.push(path)
    options.read?.(navigation, reads.length)
    if (path !== "navigation") throw new Error("Unexpected read")
    return navigation
  }
  function write(method, path, body) {
    writes.push({ method, path, body })
    if (options.write) return options.write(path, body)
    if (path === "fs/mkdir") {
      mkdirSync(body.path)
      return { path: body.path }
    }
    const file = new URLSearchParams(path.split("?")[1]).get("path")
    writeFileSync(file, body.content, { flag: "wx" })
    return snapshot(file)
  }
  const adapter = createEntries({ inspector, info, routes, get, write, verifyTab })
  function list(id = tree, path = root) {
    inspector.request(id, routes)
    const entries = readdirSync(path, { withFileTypes: true }).map((row) => ({
      name: row.name,
      path: join(path, row.name),
      isDirectory: row.isDirectory(),
      isSymbolicLink: row.isSymbolicLink()
    }))
    const reply = inspector.reply(id, { path, entries })
    adapter.offer(id, reply)
    return reply
  }
  const input = {
    ticket: 1,
    root: tree,
    parent: tree,
    key: list().create_key,
    name: "note.md",
    folder: false
  }
  return { ...adapter, input, base, root, tree, navigation, inspector, routes, list, writes, reads }
}

function snapshot(path) {
  return { path, content: "", version: hash("sha256", ""), size: 0, writable: true, reason: null }
}

function failure(status, ticket = 1) {
  return { route, ticket, ok: false, status }
}

function nested(f) {
  const path = join(f.root, nestedName)
  mkdirSync(path)
  const parent = f.list().entries[0].id
  const key = f.list(parent, path).create_key
  return { ...f.input, parent, key }
}

test("a new dotfolder can immediately list, create and preview a UTF-8 dotfile under its original root", async (t) => {
  const f = fixture(t)
  assert.match(f.input.key, /^[\w-]{16,64}$/)
  const name = ".Résumé 📎"
  const directory = join(f.root, name)
  const folder = await f.create({ ...f.input, folder: true, name })
  assert.deepEqual(folder, {
    route,
    ticket: 1,
    ok: true,
    status: "created",
    entry: { id: "tree:1", kind: "folder", title: name }
  })
  assert.deepEqual(f.list().entries, [folder.entry])
  const parent = folder.entry.id
  const listing = f.list(parent, directory)
  assert.ok(!JSON.stringify(listing).includes(f.root))
  const title = ".計画 + 100% & #1.md"
  const file = join(directory, title)
  const result = await f.create({
    ...f.input,
    ticket: 2,
    parent,
    key: listing.create_key,
    name: title
  })
  assert.deepEqual(result, {
    route,
    ticket: 2,
    ok: true,
    status: "created",
    entry: { id: "preview:2", kind: "file", title, format: "md" }
  })
  const renewed = f.grant(result)
  assert.ok(renewed && renewed !== listing.create_key)
  assert.deepEqual(f.list(parent, directory).entries, [result.entry])
  const path = "fs/document?" + new URLSearchParams({ path: file })
  assert.deepEqual(f.writes, [
    { method: "POST", path: "fs/mkdir", body: { path: directory } },
    { method: "POST", path, body: { content: "" } }
  ])
  assert.equal(readFileSync(file, "utf8"), "")
  assert.equal(f.inspector.request(result.entry.id, f.routes), path)
  assert.equal(f.inspector.reply(result.entry.id, snapshot(file)).document, "")
})

test("a file-backed tree returns native image and unsupported tabs without guessing file type", async (t) => {
  const f = fixture(t, {
    setup(navigation, root) {
      Object.assign(navigation.panes[0], {
        paneType: "file",
        resourceKind: "file",
        resourceId: join(root, "source.md")
      })
      writeFileSync(join(root, "source.md"), "original")
    }
  })
  const image = await f.create({ ...f.input, name: "icon.PNG" })
  assert.equal(image.entry.raster, true)
  const binary = await f.create({ ...f.input, name: "unknown.bin", ticket: 2 })
  assert.equal(binary.entry.unsupported, true)
  const { entries } = f.list()
  assert.deepEqual(
    entries.find((row) => row.title === "icon.PNG"),
    image.entry
  )
  assert.deepEqual(
    entries.find((row) => row.title === "unknown.bin"),
    binary.entry
  )
  f.navigation.panes[0].resourceId = join(f.root, "other.md")
  const input = { ...f.input, ticket: 3, key: f.list().create_key }
  assert.deepEqual(await f.create(input), failure("changed", 3))
  assert.equal(f.writes.length, 2)
})

test("only genuine current folder listings can supply a key and keys stay scoped to each reader", async (t) => {
  const f = fixture(t)
  const other = fixture(t)
  const gallery = "links:" + f.tree
  const page = f.inspector.reply(gallery, { links: [] })
  f.offer(gallery, page)
  assert.equal(page.create_key, undefined)
  const fake = { route: f.tree, ok: true, entries: [] }
  f.offer(f.tree, fake)
  assert.equal(fake.create_key, undefined)

  const input = nested(f)
  const root = f.list().create_key
  for (const changes of [
    { key: root },
    { parent: f.tree },
    { root: input.parent },
    { key: other.input.key }
  ])
    assert.deepEqual(await f.create({ ...input, ...changes }), failure("changed"))
  assert.deepEqual(await f.create(f.input), failure("changed"))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
})

test("the wire shape rejects extra, inherited, mistyped and unsafe values without echoing them", async (t) => {
  const f = fixture(t)
  for (const ticket of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, f.root, null])
    assert.deepEqual(await f.create({ ...f.input, ticket }), failure("blocked", 0))
  for (const changes of [
    { path: f.root },
    { folder: 1 },
    { root: f.root },
    { key: [] },
    { parent: "preview:1" },
    { name: null },
    { [Symbol("extra")]: true }
  ])
    assert.deepEqual(await f.create({ ...f.input, ...changes }), failure("blocked"))
  const inherited = Object.create(f.input)
  for (const bad of [null, undefined, [], inherited])
    assert.deepEqual(await f.create(bad), failure("blocked", 0))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
})

test("reserved and unsafe components are rejected before I/O and a 255-byte name is preserved", async (t) => {
  const f = fixture(t)
  for (const name of [
    "",
    " ",
    ".",
    "..",
    ".git",
    ".GiT",
    ".git\u200b",
    ".g\u200bit",
    ".\u200b",
    "\u200b.env",
    ".git/config",
    " .env",
    "/tmp",
    "a/b",
    "a\\b",
    "a:b",
    "x\0y",
    "x\ny",
    "\u202Etxt",
    "\uD800",
    "\u200b",
    "é".repeat(128)
  ])
    assert.deepEqual(await f.create({ ...f.input, name }), failure("invalid"))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
  const name = "." + "é".repeat(127)
  assert.equal((await f.create({ ...f.input, name })).entry.title, name)
})

test("files, directories and dangling links all conflict before dispatch", async (t) => {
  const f = fixture(t)
  writeFileSync(join(f.root, "existing"), "keep")
  mkdirSync(join(f.root, "folder"))
  symlinkSync(join(f.base, "missing"), join(f.root, ".link"))
  for (const name of ["existing", "folder", ".link"])
    for (const folder of [true, false])
      assert.deepEqual(await f.create({ ...f.input, name, folder }), failure("conflict"))
  assert.equal(readFileSync(join(f.root, "existing"), "utf8"), "keep")
  assert.deepEqual(f.writes, [])
})

test("replacement between request, listing, offer or dispatch never authorizes a different directory", async (t) => {
  const f = fixture(t)
  function replace(name) {
    renameSync(f.root, join(f.base, name))
    mkdirSync(f.root)
  }
  f.inspector.request(f.tree, f.routes)
  replace("first")
  const changed = f.inspector.reply(f.tree, { path: f.root, entries: [] })
  f.offer(f.tree, changed)
  assert.equal(changed.create_key, undefined)
  const listing = f.inspector.reply(f.tree, { path: f.root, entries: [] })
  replace("second")
  f.offer(f.tree, listing)
  assert.equal(listing.create_key, undefined)
  const key = f.list().create_key
  replace("third")
  assert.deepEqual(await f.create({ ...f.input, key }), failure("changed"))
  assert.deepEqual(f.writes, [])
})

test("dotfolder keys bind both filesystem identities even during the navigation read", async (t) => {
  for (const change of ["parent", "root", "symlink"]) {
    const f = fixture(t, {
      read() {
        const directory = join(f.root, nestedName)
        const saved = join(f.base, "saved")
        if (change === "root") {
          renameSync(f.root, saved)
          mkdirSync(f.root)
          renameSync(join(saved, nestedName), directory)
          return
        }
        renameSync(directory, saved)
        if (change === "parent") mkdirSync(directory)
        else symlinkSync(saved, directory)
      }
    })
    assert.deepEqual(await f.create(nested(f)), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("route and navigation ownership are revalidated against the offered source", async (t) => {
  for (const change of [
    (f) => f.routes.delete(sessionId),
    (f) => {
      f.routes.get(sessionId).createdAt = later
    },
    (f) => {
      f.navigation.panes[0].createdAt = later
    },
    (f) => {
      f.navigation.workspaces[0].createdAt = later
    },
    (f) => {
      f.navigation.workspaces[0].isArchived = true
    },
    (f) => {
      f.navigation.checkouts[0].retiredAt = later
    },
    (f) => {
      f.navigation.checkouts[0].createdAt = later
    },
    (f) => {
      f.navigation.projects[0].disabled = true
    },
    (f) =>
      f.navigation.checkouts.push({
        ...f.navigation.checkouts[0],
        id: "nested",
        path: join(f.root, nestedName)
      })
  ]) {
    const f = fixture(t)
    const input = nested(f)
    change(f)
    assert.deepEqual(await f.create(input), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("a concurrent action cannot publish twice and an uncertain ticket cannot be replayed", async (t) => {
  const f = fixture(t, {
    write() {
      throw new Error(f.root)
    }
  })
  const first = f.create(f.input)
  const second = f.create({ ...f.input, ticket: 2 })
  assert.deepEqual(await first, failure("unconfirmed"))
  assert.deepEqual(await second, failure("blocked", 2))
  assert.deepEqual(await f.create(f.input), failure("blocked"))
  assert.equal(f.writes.length, 1)
})

test("explicit rejection, racing conflicts and transport failures return sanitized statuses", async (t) => {
  for (const [status, expected] of [
    [403, "blocked"],
    [409, "conflict"],
    [500, "unconfirmed"]
  ]) {
    const f = fixture(t, {
      write() {
        throw Object.assign(new Error(f.root), { status })
      }
    })
    assert.deepEqual(await f.create(f.input), failure(expected))
    assert.equal(f.writes.length, 1)
  }
})

test("a success requires matching document metadata and an empty canonical single-link file", async (t) => {
  for (const change of [
    "missing",
    "nonempty",
    "link",
    "hardlink",
    "directory",
    "path",
    "version",
    "content",
    "size"
  ]) {
    const f = fixture(t, {
      write() {
        const path = join(f.root, f.input.name)
        const reply = snapshot(path)
        if (change === "missing") return reply
        if (change === "directory") mkdirSync(path)
        else if (change === "link") symlinkSync(f.base, path)
        else writeFileSync(path, change === "nonempty" ? "changed" : "")
        if (change === "hardlink") linkSync(path, join(f.root, "alias"))
        if (Object.hasOwn(reply, change)) reply[change] = f.base
        return reply
      }
    })
    assert.deepEqual(await f.create(f.input), failure("unconfirmed"))
    assert.equal(f.writes.length, 1)
  }
})

test("after dispatch, an ownership change or failed confirmation cannot report success or trigger retries", async (t) => {
  for (const change of ["owner", "read", "parent", "target"]) {
    const f = fixture(t, {
      read(navigation, count) {
        if (count !== 2) return
        if (change === "owner") navigation.checkouts[0].createdAt = later
        if (change === "read") throw new Error(f.root)
        if (change === "target") {
          const target = join(f.root, f.input.name)
          renameSync(target, join(f.base, "original"))
          mkdirSync(target)
        }
        if (change === "parent") {
          renameSync(f.root, join(f.base, "original"))
          mkdirSync(join(f.root, f.input.name), { recursive: true })
        }
      }
    })
    assert.deepEqual(await f.create({ ...f.input, folder: true }), failure("unconfirmed"))
    assert.equal(f.writes.length, 1)
  }
})

test("folder acknowledgments cannot contradict the requested path or actual directory", async (t) => {
  for (const change of ["error", "path", "missing", "file", "link", "type", "failed"]) {
    const f = fixture(t, {
      write(endpoint, { path }) {
        if (change === "file") writeFileSync(path, "")
        else if (change === "link") symlinkSync(f.base, path)
        else mkdirSync(path)
        if (change === "error") return { path, ok: false, error: f.root }
        if (change === "path") return { path: f.root }
        if (change === "missing") return {}
        if (change === "type") return { path, isDirectory: false }
        if (change === "failed") return { path, created: false }
        return { path }
      }
    })
    assert.deepEqual(await f.create({ ...f.input, folder: true }), failure("unconfirmed"))
    assert.equal(f.writes.length, 1)
  }
})

test("navigation cannot redirect a pending request by mutating the input or reloading the tree", async (t) => {
  const f = fixture(t)
  const action = f.create(f.input)
  Object.assign(f.input, { ticket: 2, name: "../secret", folder: true })
  const result = await action
  assert.equal(result.ticket, 1)
  assert.equal(result.entry.title, "note.md")
  assert.equal(result.entry.kind, "file")
  const pending = f.create({ ...f.input, name: "docs" })
  f.list()
  assert.deepEqual(await pending, failure("changed", 2))
  assert.equal(f.writes.length, 1)
})

test("a matching checkout scope alone cannot authorize creation after the source pane closes", (t) => {
  const f = fixture(t)
  const pane = { ...f.routes.get(sessionId), id: "another", pane: "other" }
  f.routes.set(pane.id, pane)
  f.routes.delete(sessionId)
  assert.equal(f.list().create_key, undefined)
})

test("a folder on disk does not confirm a response missing the created path", async (t) => {
  const f = fixture(t, {
    write(endpoint, { path }) {
      if (path === join(f.root, "new")) mkdirSync(path)
      return { ok: true }
    }
  })
  const folder = { ...f.input, folder: true }
  assert.deepEqual(await f.create(folder), failure("unconfirmed"))
  const next = await f.create({ ...folder, ticket: 2, name: "new" })
  assert.equal(next.status, "unconfirmed")
  assert.equal(f.list().entries[0].title, "new")
})

test("failed initial navigation never dispatches or leaks its error", async (t) => {
  const f = fixture(t, {
    read() {
      throw new Error(f.root)
    }
  })
  assert.deepEqual(await f.create(f.input), failure("blocked"))
  assert.deepEqual(f.writes, [])
})
