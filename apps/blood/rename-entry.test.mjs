import assert from "node:assert/strict"
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, sep } from "node:path"
import { test } from "node:test"

import { createEntries } from "./create-entry.mjs"
import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { Inspector } from "./inspector.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

const route = "@rename-entry"

function fixture(t, options = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-rename-")))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, "checkout")
  mkdirSync(root)
  const file = join(root, "draft.txt")
  writeFileSync(file, "original")
  const info = { id: "local", kind: "local" }
  const { navigation } = chat(root)
  const { routes, workspaces } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const tree = workspaces[0].home.folder
  const reads = []
  const writes = []

  function get(path) {
    reads.push(path)
    options.read?.(navigation, reads.length)
    return navigation
  }

  function write(method, path, body) {
    writes.push({ method, path, body })
    for (const item of Object.values(body)) {
      const parent = realpathSync.native(dirname(item))
      if (parent !== root && !parent.startsWith(root + sep)) throw new Error("Outside fixture")
    }
    if (options.write) return options.write(body)
    if (path === "fs/mkdir") {
      mkdirSync(body.path)
      return { path: body.path }
    }
    return move(body)
  }

  const edits = createEntries({ inspector, info, routes, get, write, verifyTab })

  function list(id = tree, path = root, rows = entries(path)) {
    inspector.request(id, routes)
    const reply = inspector.reply(id, { path, entries: rows })
    edits.offer(id, reply)
    return reply
  }

  const listing = list()
  const input = {
    ticket: 1,
    root: tree,
    parent: tree,
    key: listing.create_key,
    id: listed(listing, "draft.txt"),
    name: "final.md"
  }
  const reader = { inspector, routes, navigation, tree, list, listing }
  return { ...edits, ...reader, input, root, base, file, reads, writes }
}

function entries(path) {
  return readdirSync(path, { withFileTypes: true }).map((row) => ({
    name: row.name,
    path: join(path, row.name),
    isDirectory: row.isDirectory(),
    isSymbolicLink: row.isSymbolicLink()
  }))
}

function listed(reply, title) {
  return reply.entries.find((entry) => entry.title === title).id
}

function move({ from, to }) {
  renameSync(from, to)
  return { path: to }
}

function failure(status, ticket = 1) {
  return { route, ticket, ok: false, status }
}

function folderRequest(f) {
  const directory = join(f.root, "docs")
  mkdirSync(directory)
  writeFileSync(join(directory, "draft.txt"), "nested")
  const listing = f.list()
  const id = listed(listing, "docs")
  return { ...f.input, key: listing.create_key, id, name: "papers" }
}

test("a file rename preserves contents and returns the inspector's new preview and format", async (t) => {
  const f = fixture(t)
  const name = "計画 + 100% & #1.md"
  const to = join(f.root, name)
  const result = await f.rename({ ...f.input, name })
  assert.deepEqual(result, {
    route,
    ticket: 1,
    ok: true,
    status: "renamed",
    entry: { id: f.input.id, title: name, kind: "file", format: "md" }
  })
  assert.deepEqual(f.reads, ["navigation", "navigation"])
  assert.deepEqual(f.writes, [{ method: "POST", path: "fs/move", body: { from: f.file, to } }])
  assert.equal(lstatSync(f.file, { throwIfNoEntry: false }), undefined)
  assert.equal(readFileSync(to, "utf8"), "original")
  assert.equal(
    f.inspector.request(result.entry.id, f.routes),
    "fs/document?" + new URLSearchParams({ path: to })
  )
  assert.deepEqual(f.list().entries, [result.entry])
})

test("a directory renamed to a dotfolder can list and rename its children", async (t) => {
  const f = fixture(t)
  const request = { ...folderRequest(f), name: ".github" }
  const result = await f.rename(request)
  assert.equal(result.status, "renamed")
  const parent = listed(f.list(), ".github")
  assert.deepEqual(result.entry, { id: parent, title: ".github", kind: "folder" })
  const path = join(f.root, ".github")
  const child = f.list(parent, path)
  const input = {
    ...f.input,
    ticket: 2,
    parent,
    key: child.create_key,
    id: listed(child, "draft.txt")
  }
  const dotfile = await f.rename({ ...input, name: ".gitignore" })
  assert.equal(dotfile.entry.id, input.id)
  assert.equal(dotfile.entry.title, ".gitignore")
  const { entries: rows, create_key: key } = f.list(parent, path)
  assert.deepEqual(rows, [dotfile.entry])
  const renamed = await f.rename({ ...input, ticket: 3, key, name: "Picture.PNG" })
  assert.equal(renamed.entry.raster, true)
  assert.deepEqual(f.list(parent, path).entries, [renamed.entry])
  assert.equal(readFileSync(join(path, "Picture.PNG"), "utf8"), "nested")
  assert.equal(readFileSync(f.file, "utf8"), "original")
})

test("a created folder needs a fresh listing and ticket before it can be renamed", async (t) => {
  const f = fixture(t)
  const { ticket, root, parent, key } = f.input
  const created = await f.create({ ticket, root, parent, key, name: "docs", folder: true })
  const input = { ...f.input, ticket: 2, id: created.entry.id, name: "papers" }
  assert.deepEqual(await f.rename(input), failure("changed", 2))
  input.key = f.list().create_key
  assert.deepEqual(await f.rename({ ...input, ticket }), failure("blocked"))
  assert.equal((await f.rename(input)).status, "renamed")
})

test("the request has exactly six own data fields and a safe name", async (t) => {
  const f = fixture(t)
  for (const ticket of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null])
    assert.deepEqual(await f.rename({ ...f.input, ticket }), failure("blocked", 0))
  for (const input of [null, undefined, [], Object.create(f.input)])
    assert.deepEqual(await f.rename(input), failure("blocked", 0))
  for (const fields of [
    { from: f.file },
    { to: f.root },
    { folder: false },
    { [Symbol("extra")]: true },
    { id: f.file },
    { id: [] },
    { root: f.input.id },
    { parent: 0 },
    { key: null },
    { name: 1 }
  ])
    assert.deepEqual(await f.rename({ ...f.input, ...fields }), failure("blocked"))
  const accessor = Object.defineProperty({ ...f.input }, "id", { get: () => f.input.id })
  assert.deepEqual(await f.rename(accessor), failure("blocked"))
  const invalid = ["", "draft.txt", ".", "..", ".git", " x", "a/b", "a\\b", "a:b", "a\0b"]
  for (const name of [...invalid, ".GIT", ".gi\u200bt", "\u202Etxt", "\uD800", "é".repeat(128)])
    assert.deepEqual(await f.rename({ ...f.input, name }), failure("invalid"))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
})

test("only IDs displayed in this parent's latest offer can name the source", async (t) => {
  const f = fixture(t)
  const folder = folderRequest(f)
  const nested = f.list(folder.id, join(f.root, "docs"))
  const child = listed(nested, "draft.txt")
  for (const input of [
    f.input,
    { ...folder, root: folder.id },
    { ...folder, parent: folder.id },
    { ...folder, key: nested.create_key },
    { ...folder, id: f.tree },
    { ...folder, id: child },
    { ...folder, id: "preview:4095" },
    { ...folder, id: f.input.id, parent: folder.id, key: nested.create_key }
  ])
    assert.deepEqual(await f.rename(input), failure("changed"))
  const hidden = f.list(f.tree, f.root, [])
  hidden.entries.push(f.listing.entries[0])
  assert.deepEqual(await f.rename({ ...f.input, key: hidden.create_key }), failure("changed"))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.writes, [])
})

test("changing the reply or caller input cannot redirect a pending rename", async (t) => {
  const f = fixture(t)
  const other = join(f.root, "other.txt")
  writeFileSync(other, "private")
  f.listing.entries[0].title = "other.txt"
  const pending = f.rename(f.input)
  Object.assign(f.input, { ticket: 2, id: f.tree, name: "../other.txt" })
  assert.equal((await pending).ticket, 1)
  assert.equal(readFileSync(join(f.root, "final.md"), "utf8"), "original")
  assert.equal(readFileSync(other, "utf8"), "private")
})

test("a new pane ID for the same file invalidates the displayed preview ID", async (t) => {
  const f = fixture(t)
  f.navigation.panes.push({
    ...f.navigation.panes[0],
    id: "editor",
    paneType: "file",
    resourceKind: "file",
    resourceId: f.file
  })
  const fresh = projectNavigation({ id: "local", kind: "local" }, f.navigation)
  for (const [id, source] of fresh.routes) f.routes.set(id, source)
  f.inspector.register(fresh.workspaces, f.routes)
  assert.deepEqual(await f.rename(f.input), failure("changed"))
  assert.equal(listed(f.list(), "draft.txt"), "file:editor")
  assert.deepEqual(f.writes, [])
})

test("unverified entries cannot gain permission by becoming regular files after listing", async (t) => {
  for (const change of ["missing", "folder", "symlink", "hardlink"]) {
    const f = fixture(t)
    const rows = entries(f.root)
    const saved = join(f.base, "saved")
    renameSync(f.file, saved)
    if (change === "folder") mkdirSync(f.file)
    if (change === "symlink") symlinkSync(saved, f.file)
    if (change === "hardlink") linkSync(saved, f.file)
    const reply = f.list(f.tree, f.root, rows)
    rmSync(f.file, { recursive: true, force: true })
    renameSync(saved, f.file)
    assert.deepEqual(await f.rename({ ...f.input, key: reply.create_key }), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("replacement, removal or linking between listing and dispatch invalidates the source", async (t) => {
  for (const change of ["file", "folder", "gone", "symlink", "hardlink", "during read"]) {
    const f = fixture(t, {
      read() {
        if (change === "during read") replace()
      }
    })
    let input = f.input
    if (change === "folder") input = folderRequest(f)
    function replace() {
      const saved = join(f.base, "saved")
      if (change === "hardlink") {
        linkSync(f.file, saved)
        return
      }
      if (change === "folder") {
        const directory = join(f.root, "docs")
        renameSync(directory, saved)
        mkdirSync(directory)
        return
      }
      renameSync(f.file, saved)
      if (change === "symlink") symlinkSync(saved, f.file)
      else if (change !== "gone") writeFileSync(f.file, "original")
    }
    if (change !== "during read") replace()
    assert.deepEqual(await f.rename(input), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("a displayed name remains reserved until the parent is listed again", async (t) => {
  const f = fixture(t)
  const to = join(f.root, f.input.name)
  writeFileSync(to, "other")
  const key = f.list().create_key
  rmSync(to)
  assert.deepEqual(await f.rename({ ...f.input, key }), failure("conflict"))
  assert.deepEqual(f.writes, [])
  assert.equal((await f.rename({ ...f.input, key: f.list().create_key })).status, "renamed")
})

test("even unlisted files, folders and dangling links at the destination prevent dispatch", async (t) => {
  for (const change of ["file", "folder", "dangling"]) {
    const f = fixture(t, {
      read() {
        const to = join(f.root, f.input.name)
        if (change === "file") writeFileSync(to, "keep")
        if (change === "folder") mkdirSync(to)
        if (change === "dangling") symlinkSync(join(f.base, "missing"), to)
      }
    })
    assert.deepEqual(await f.rename(f.input), failure("conflict"))
    assert.deepEqual(f.writes, [])
    assert.equal(readFileSync(f.file, "utf8"), "original")
  }
})

function claim(navigation, kind, path) {
  if (kind === "checkout") {
    navigation.checkouts.push({ ...navigation.checkouts[0], id: "other", path })
  } else {
    navigation.workspaces.push({
      ...navigation.workspaces[0],
      id: "other",
      mainSessionId: null,
      rootDirectory: path
    })
  }
}

test("neither side of a rename can cross a checkout or workspace boundary", async (t) => {
  for (const kind of ["checkout", "workspace"]) {
    for (const relative of ["docs", "docs/nested", "papers", "papers/nested", "old/../docs"]) {
      const f = fixture(t)
      const input = folderRequest(f)
      claim(f.navigation, kind, f.root + sep + relative)
      assert.deepEqual(await f.rename(input), failure("changed"))
      assert.deepEqual(f.writes, [])
    }
    const f = fixture(t)
    const { id: parent } = folderRequest(f)
    const path = join(f.root, "docs")
    const listing = f.list(parent, path)
    const input = { ...f.input, parent, id: listed(listing, "draft.txt"), key: listing.create_key }
    claim(f.navigation, kind, path)
    assert.deepEqual(await f.rename(input), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("a sibling with a shared prefix is outside the moved subtree", async (t) => {
  const f = fixture(t)
  const input = folderRequest(f)
  claim(f.navigation, "checkout", join(f.root, "docs-old"))
  claim(f.navigation, "workspace", join(f.root, "papers2"))
  assert.equal((await f.rename(input)).status, "renamed")
})

test("a reload, route change or new root during navigation cannot retarget the request", async (t) => {
  for (const change of ["listing", "pane", "session", "root"]) {
    const f = fixture(t, {
      read(navigation) {
        if (change === "listing") f.list()
        if (change === "pane") navigation.panes[0].createdAt = later
        if (change === "session") f.routes.delete(sessionId)
        if (change === "root") {
          const saved = join(f.base, "saved")
          renameSync(f.root, saved)
          mkdirSync(f.root)
          renameSync(join(saved, "draft.txt"), f.file)
        }
      }
    })
    assert.deepEqual(await f.rename(f.input), failure("changed"))
    assert.deepEqual(f.writes, [])
  }
})

test("only a matching move receipt and the original identity at the new path confirm success", async (t) => {
  const replacements = ["hardlink", "symlink", "recreated", "directory"]
  for (const change of ["absent", "copy", "wrong", "extra", ...replacements]) {
    const f = fixture(t, {
      write({ from, to }) {
        if (change === "absent") return { path: to }
        if (change === "copy") {
          writeFileSync(to, "original")
          rmSync(from)
          return { path: to }
        }
        const reply = move({ from, to })
        if (change === "wrong") return { path: from }
        if (change === "extra") return { path: to, error: from }
        if (change === "hardlink") linkSync(to, join(f.base, "link"))
        if (change === "recreated") writeFileSync(from, "replacement")
        if (change === "symlink" || change === "directory") {
          const saved = join(f.base, "saved")
          renameSync(to, saved)
          if (change === "directory") mkdirSync(to)
          else symlinkSync(saved, to)
        }
        return reply
      }
    })
    let input = f.input
    if (change === "directory") input = folderRequest(f)
    assert.deepEqual(await f.rename(input), failure("unconfirmed"))
    assert.deepEqual(await f.rename(input), failure("blocked"))
    assert.equal(f.writes.length, 1)
  }
})

test("confirmation rechecks both paths, the offer and the owner after its final read", async (t) => {
  for (const change of ["listing", "owner", "checkout", "workspace", "target", "source", "read"]) {
    const f = fixture(t, {
      read(navigation, count) {
        if (count !== 2) return
        const to = join(f.root, f.input.name)
        if (change === "listing") f.list()
        if (change === "owner") navigation.projects[0].createdAt = later
        if (change === "checkout") claim(navigation, "checkout", f.file)
        if (change === "workspace") claim(navigation, "workspace", to)
        if (change === "target") {
          renameSync(to, join(f.base, "saved"))
          writeFileSync(to, "original")
        }
        if (change === "source") symlinkSync(to, f.file)
        if (change === "read") throw new Error(f.root)
      }
    })
    assert.deepEqual(await f.rename(f.input), failure("unconfirmed"))
    assert.equal(f.writes.length, 1)
  }
})

test("server rejection and uncertain transport never leak paths or retry", async (t) => {
  for (const [status, expected] of [
    [409, "conflict"],
    [403, "blocked"],
    [404, "changed"],
    [408, "unconfirmed"],
    [500, "unconfirmed"]
  ]) {
    const f = fixture(t, {
      write({ from }) {
        throw Object.assign(new Error(from), { status })
      }
    })
    assert.deepEqual(await f.rename(f.input), failure(expected))
    assert.deepEqual(await f.rename(f.input), failure("blocked"))
    assert.equal(f.writes.length, 1)
  }
})

test("create and rename share dispatched tickets and reserve both sides of a pending move", async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = fixture(t, {
    async write(body) {
      if (f.writes.length !== 1) throw new Error("Unexpected write")
      started.resolve()
      await finish.promise
      return move(body)
    }
  })
  const { root, parent, name, key } = f.input
  const create = { ticket: 2, root, parent, key, name, folder: true }
  const pending = f.rename(f.input)
  await Promise.race([started.promise, pending])
  try {
    assert.deepEqual(
      await f.rename({ ...f.input, ticket: 3, name: "other" }),
      failure("blocked", 3)
    )
    const blocked = { ...failure("blocked", 2), route: "@create-entry" }
    assert.deepEqual(await f.create(create), blocked)
    assert.deepEqual(await f.create({ ...create, name: "draft.txt" }), blocked)
  } finally {
    finish.resolve()
  }
  assert.equal((await pending).status, "renamed")
  const replay = await f.create({ ...create, name: "other", ticket: 1 })
  assert.deepEqual(replay, { ...failure("blocked"), route: "@create-entry" })
  assert.equal(f.writes.length, 1)
})
