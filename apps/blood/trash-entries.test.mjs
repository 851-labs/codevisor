import assert from "node:assert/strict"
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { later, sessionId } from "./delivery-fixture.mjs"
import { entries, fixture, target } from "./trash-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

function failure(status, ticket = 1) {
  return { ok: false, ticket, status, removed: [] }
}

function native(path) {
  const stat = lstatSync(path, { bigint: true })
  return {
    path,
    dev: String(stat.dev),
    ino: String(stat.ino),
    birthtimeNs: String(stat.birthtimeNs),
    folder: stat.isDirectory()
  }
}

test("one batch uses the create keys and exact native identities from two parents", async (t) => {
  const f = fixture(t)
  const child = target(f.list(f.folder.id, f.docs), "note.md")
  const expected = [native(f.draft), native(f.note)]
  const removed = [f.file.id, child.id]
  const input = { ...f.input, targets: [f.file, child] }
  const pending = f.trash(input)
  input.ticket = 8
  input.targets[0].id = f.folder.id
  f.listing.entries.length = 0
  assert.deepEqual(await pending, {
    ok: true,
    ticket: 1,
    status: "trashed",
    removed
  })
  assert.deepEqual(f.calls, [expected])
  assert.deepEqual(f.reads, ["navigation", "navigation"])
  assert.equal(readFileSync(join(f.bin, "0"), "utf8"), "draft")
  assert.equal(readFileSync(join(f.bin, "1"), "utf8"), "note")
  assert.deepEqual(readdirSync(f.root), ["docs"])
  assert.deepEqual(readdirSync(f.docs), [])
})

test("folder receipts include listed and linked previews and every verified pane in the subtree", async (t) => {
  const panes = { first: "docs/open.txt", second: "docs/open.txt", sibling: "docs-old/open.txt" }
  const f = fixture(t, { panes })
  writeFileSync(join(f.docs, "open.txt"), "registered")
  const child = target(f.list(f.folder.id, f.docs), "note.md")
  writeFileSync(join(f.docs, "linked.txt"), "linked")
  const [link] = f.inspector.links(f.routes.get(sessionId), [{ text: "[link](docs/linked.txt)" }])
  const expected = native(f.docs)
  const result = await f.trash({ ...f.input, targets: [f.folder] })
  assert.deepEqual(result, {
    ok: true,
    ticket: 1,
    status: "trashed",
    removed: ["file:first", "file:second", child.id, link.tab.id]
  })
  assert.deepEqual(f.calls, [[expected]])
  assert.equal(readFileSync(join(f.bin, "0", "note.md"), "utf8"), "note")
  assert.equal(f.routes.get("file:first").path, join(f.docs, "open.txt"))
})

test("a registered target returns each pane once and leaves tab handling to the caller", async (t) => {
  const f = fixture(t, { panes: { editor: "draft.txt", other: "draft.txt" } })
  const result = await f.trash(f.input)
  assert.equal(result.ok, true)
  assert.deepEqual(
    result.removed.toSorted((a, b) => a.localeCompare(b)),
    ["file:editor", "file:other"]
  )
  assert.equal(f.routes.get(f.file.id).path, f.draft)
})

test("an inspector ID cannot outlive its registered pane or authorize its replacement", async (t) => {
  for (const change of ["closed", "replaced"]) {
    const f = fixture(t, { panes: { editor: "draft.txt" } })
    if (change === "closed") {
      f.navigation.panes.pop()
      f.routes.delete(f.file.id)
    } else {
      f.navigation.panes[1].createdAt = later
      f.routes.get(f.file.id).createdAt = later
    }
    assert.deepEqual(await f.trash(f.input), failure("changed"))
    assert.deepEqual(f.calls, [])
  }
})

test("registering a preview requires a fresh listing and reports both document IDs", async (t) => {
  const f = fixture(t)
  f.navigation.panes.push({
    ...f.navigation.panes[0],
    id: "editor",
    paneType: "file",
    resourceKind: "file",
    resourceId: f.draft
  })
  const fresh = projectNavigation(f.info, f.navigation)
  f.routes.set("file:editor", fresh.routes.get("file:editor"))
  assert.deepEqual(await f.trash(f.input), failure("changed"))
  assert.deepEqual(f.calls, [])

  f.inspector.register(fresh.workspaces, f.routes)
  const registered = target(f.list(), "draft.txt")
  const result = await f.trash({ ...f.input, ticket: 2, targets: [registered] })
  assert.deepEqual(result, {
    ok: true,
    ticket: 2,
    status: "trashed",
    removed: ["file:editor", f.file.id]
  })
})

test("only positive safe tickets and exact data records and dense target arrays are accepted", async (t) => {
  const f = fixture(t)
  for (const ticket of [0, -2, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null])
    assert.deepEqual(await f.trash({ ...f.input, ticket }), failure("blocked", 0))
  for (const input of [null, [], Object.create(f.input), undefined])
    assert.deepEqual(await f.trash(input), failure("blocked", 0))
  let accessed = false
  const accessor = {
    get() {
      accessed = true
      return f.file.id
    }
  }
  const bad = [
    { ...f.file, path: f.draft },
    { ...f.file, [Symbol("extra")]: true },
    { ...f.file, parent: [] },
    { ...f.file, key: null },
    { ...f.file, id: f.draft },
    Object.create(f.file),
    Object.defineProperty({ ...f.file }, "id", accessor)
  ]
  for (const targets of [
    [],
    null,
    {},
    Array(1),
    Object.defineProperty([], 0, accessor),
    Object.assign([f.file], { extra: 1 }),
    ...bad.map((row) => [row])
  ]) {
    assert.deepEqual(await f.trash({ ...f.input, targets }), failure("blocked"))
  }
  for (const fields of [{ root: f.draft }, { path: f.draft }, { [Symbol("extra")]: true }])
    assert.deepEqual(await f.trash({ ...f.input, ...fields }), failure("blocked"))
  assert.equal(accessed, false)
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.calls, [])
})

test("roots, swapped parents, stale keys and unlisted children have no authority", async (t) => {
  const f = fixture(t)
  const child = target(f.list(f.folder.id, f.docs), "note.md")
  for (const fields of [
    { id: f.tree },
    { id: child.id },
    { parent: child.parent },
    { key: child.key },
    { id: "preview:4095" },
    { key: "expired" }
  ]) {
    const targets = [{ ...f.file, ...fields }]
    assert.deepEqual(await f.trash({ ...f.input, targets }), failure("changed"))
  }
  assert.deepEqual(await f.trash({ ...f.input, root: f.folder.id }), failure("changed"))
  const empty = f.list(f.tree, f.root, [])
  empty.entries.push(...f.listing.entries)
  assert.deepEqual(await f.trash(f.input), failure("changed"))
  const targets = [target(empty, "draft.txt")]
  assert.deepEqual(await f.trash({ ...f.input, targets }), failure("changed"))
  assert.deepEqual(f.reads, [])
  assert.deepEqual(f.calls, [])
})

test("duplicate and nested selections are blocked in either order", async (t) => {
  const f = fixture(t)
  const child = target(f.list(f.folder.id, f.docs), "note.md")
  for (const targets of [
    [f.file, f.file],
    [f.folder, child],
    [child, f.folder]
  ])
    assert.deepEqual(await f.trash({ ...f.input, targets }), failure("blocked"))
  assert.deepEqual(f.calls, [])
})

test("restoring a trashed folder does not reactivate an old descendant listing", async (t) => {
  const f = fixture(t)
  const child = target(f.list(f.folder.id, f.docs), "note.md")
  const result = await f.trash({ ...f.input, targets: [f.folder] })
  assert.equal(result.ok, true)
  renameSync(join(f.bin, "0"), f.docs)
  const input = { ...f.input, ticket: 2, targets: [child] }
  assert.deepEqual(await f.trash(input), failure("changed", 2))
  assert.equal(f.calls.length, 1)
  assert.equal(readFileSync(f.note, "utf8"), "note")
})

test("a new listing during confirmation survives the old attempt", async (t) => {
  let next
  const f = fixture(t, {
    read(navigation, count) {
      if (count === 2) next = target(f.list(), "docs")
    }
  })
  assert.deepEqual(await f.trash(f.input), failure("unconfirmed"))
  const result = await f.trash({ ...f.input, ticket: 2, targets: [next] })
  assert.deepEqual(result, { ok: true, ticket: 2, status: "trashed", removed: [] })
})

test("a missing key, failed listing or replayed reply cannot grant a fresh attempt", async (t) => {
  for (const change of ["missing", "failed", "replay", "copy"]) {
    const f = fixture(t)
    if (change === "replay") f.offer(f.tree, f.listing)
    if (change === "copy") f.offer(f.tree, structuredClone(f.listing))
    if (change === "missing") f.offer(f.tree, { ...f.listing, create_key: undefined })
    if (change === "failed") f.offer(f.tree, { ...f.listing, ok: false })
    assert.deepEqual(await f.trash(f.input), failure("changed"))
    assert.deepEqual(f.calls, [])
  }
})

test("a link at offer time cannot become eligible by restoring a regular file", async (t) => {
  for (const link of [linkSync, symlinkSync]) {
    const f = fixture(t)
    const rows = entries(f.root)
    const original = join(f.base, "original")
    renameSync(f.draft, original)
    link(original, f.draft)
    const listing = f.list(f.tree, f.root, rows)
    renameSync(f.draft, join(f.base, "link"))
    renameSync(original, f.draft)
    const targets = [target(listing, "draft.txt")]
    assert.deepEqual(await f.trash({ ...f.input, targets }), failure("changed"))
    assert.deepEqual(f.calls, [])
  }
})

test("the whole batch fails when a child, parent or root changes during navigation", async (t) => {
  for (const change of ["replacement", "link", "hardlink", "folder", "root", "reload"]) {
    const f = fixture(t, {
      read() {
        const saved = join(f.base, "saved")
        if (change === "reload") {
          f.list()
          return
        }
        if (change === "hardlink") {
          linkSync(f.note, saved)
          return
        }
        if (change === "folder" || change === "root") {
          const path = change === "root" ? f.root : f.docs
          renameSync(path, saved)
          mkdirSync(path)
          for (const name of readdirSync(saved)) renameSync(join(saved, name), join(path, name))
          return
        }
        renameSync(f.note, saved)
        if (change === "link") symlinkSync(saved, f.note)
        else writeFileSync(f.note, "note")
      }
    })
    const child = target(f.list(f.folder.id, f.docs), "note.md")
    assert.deepEqual(await f.trash({ ...f.input, targets: [f.file, child] }), failure("changed"))
    assert.deepEqual(f.calls, [])
  }
})

test("only active local routes, checkout owners and verified pane registrations can recycle", async (t) => {
  for (const change of [
    "remote",
    "route",
    "checkout",
    "project",
    "pane",
    "nested",
    "workspace",
    "editor"
  ]) {
    const f = fixture(t, { panes: { editor: "docs/note.md" } })
    const { projects, panes, checkouts, workspaces } = f.navigation
    if (change === "remote") f.info.kind = "remote"
    if (change === "route") f.routes.delete(sessionId)
    if (change === "checkout") checkouts[0].createdAt = later
    if (change === "project") projects[0].disabled = true
    if (change === "pane") panes[0].blocked = true
    if (change === "nested")
      checkouts.push({ ...checkouts[0], id: "other", path: join(f.docs, "nested") })
    if (change === "workspace")
      workspaces.push({ ...workspaces[0], id: "other", rootDirectory: f.docs })
    if (change === "editor") panes[1].createdAt = later
    assert.deepEqual(await f.trash({ ...f.input, targets: [f.folder] }), failure("changed"))
    assert.deepEqual(f.calls, [])
  }
})

test("an in-flight selection, its ticket and its key cannot be dispatched twice", async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const f = fixture(t, {
    recycle() {
      started.resolve()
      return finish.promise
    }
  })
  const pending = f.trash(f.input)
  await Promise.race([started.promise, pending])
  const next = { ...f.input, ticket: 2 }
  try {
    assert.deepEqual(await f.trash(next), failure("blocked", 2))
  } finally {
    finish.resolve(false)
  }
  assert.deepEqual(await pending, failure("unconfirmed"))
  assert.deepEqual(await f.trash(f.input), failure("blocked"))
  assert.deepEqual(await f.trash(next), failure("changed", 2))
  const fresh = target(f.list(), "draft.txt")
  assert.deepEqual(await f.trash({ ...f.input, targets: [fresh] }), failure("blocked"))
  assert.equal(f.calls.length, 1)
})

test("only strict confirmation and disappearance of every original path count as success", async (t) => {
  for (const change of [
    "throw",
    "truthy",
    "false",
    "partial",
    "replacement",
    "dangling",
    "owner",
    "read"
  ]) {
    const f = fixture(t, {
      recycle(items, move) {
        if (change === "throw") throw new Error(f.draft)
        if (change === "partial") return move(items.slice(0, 1))
        move(items)
        if (change === "truthy") return { ok: true }
        if (change === "false") return false
        if (change === "replacement") writeFileSync(f.draft, "new")
        if (change === "dangling") symlinkSync(join(f.base, "missing"), f.draft)
        return true
      },
      read(navigation, count) {
        if (count !== 2) return
        if (change === "owner") navigation.projects[0].createdAt = later
        if (change === "read") throw new Error(f.root)
      }
    })
    const input = { ...f.input, targets: [f.file, f.folder] }
    assert.deepEqual(await f.trash(input), failure("unconfirmed"))
    assert.deepEqual(await f.trash(input), failure("blocked"))
    assert.equal(f.calls.length, 1)
  }
})
