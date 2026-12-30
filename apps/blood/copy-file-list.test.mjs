import assert from "node:assert/strict"
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { verifiedFiles } from "./copy-file-list.mjs"
import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { Inspector } from "./inspector.mjs"
import { entries } from "./trash-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

function fixture(t, setup) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-copy-")))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, "checkout")
  const docs = join(root, "docs")
  mkdirSync(docs, { recursive: true })
  const file = join(root, "example.txt")
  const note = join(docs, "note.md")
  writeFileSync(file, "file")
  writeFileSync(note, "note")

  const info = { kind: "local", id: "local", machineId: "machine" }
  const { navigation } = chat(root)
  setup?.(navigation, { base, root, file, docs, note })
  const latest = structuredClone(navigation)
  const { routes, workspaces } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const workspace = workspaces.find((row) => row.id === "workspace")
  const tree = (workspace.home ?? workspace.tabs[0]).folder
  const reads = []
  function get(path) {
    reads.push(path)
    if (path !== "navigation") throw new Error("Unexpected read")
    return latest
  }
  const context = { info, routes, inspector, navigation, get }

  function list(id = tree, path = root, rows = entries(path)) {
    inspector.request(id, routes)
    return inspector.reply(id, { path, entries: rows })
  }

  const listing = list()
  const folder = rowId(listing, "docs")
  const input = { root: tree, ids: [rowId(listing, "example.txt")] }
  const resolve = (...ids) => verifiedFiles(context, { root: tree, ids })
  return {
    base,
    root,
    docs,
    file,
    note,
    tree,
    workspaces,
    context,
    latest,
    reads,
    list,
    listing,
    folder,
    input,
    resolve
  }
}

function rowId(listing, name) {
  return listing.entries.find((row) => row.title === name).id
}

function filePane(navigation, id, path) {
  return { ...navigation.panes[0], id, paneType: "file", resourceKind: "file", resourceId: path }
}

test("read-only listings resolve ordered folders, dotfiles and binary rows without opening them", async (t) => {
  const f = fixture(t, (_, { root }) => {
    mkdirSync(join(root, ".config"))
    writeFileSync(join(root, ".config", "settings"), "")
    writeFileSync(join(root, ".gitignore"), "*.out")
    writeFileSync(join(root, ".env"), "")
    writeFileSync(join(root, "raw #1.bin"), Buffer.alloc(160_000, 0xff))
  })
  const dot = rowId(f.listing, ".config")
  const nested = f.list(dot, join(f.root, ".config"))
  const binary = f.listing.entries.find((row) => row.title === "raw #1.bin")
  assert.equal(binary.unsupported, true)
  assert.equal(f.listing.create_key, undefined)
  assert.equal(JSON.stringify(f.listing).includes(f.root), false)
  const ids = [
    binary.id,
    rowId(nested, "settings"),
    f.folder,
    rowId(f.listing, ".gitignore"),
    rowId(f.listing, ".env")
  ]
  const expected = ["raw #1.bin", ".config/settings", "docs", ".gitignore", ".env"]
  assert.deepEqual(
    await f.resolve(...ids),
    expected.map((name) => join(f.root, name))
  )
  assert.deepEqual(await f.resolve(binary.id), [join(f.root, "raw #1.bin")])
  assert.deepEqual(f.reads, ["navigation", "navigation"])
})

test("only a dense, nonempty selection of distinct opaque rows is accepted", async (t) => {
  const f = fixture(t)
  const { root, ids } = f.input
  let accessed = false
  const accessor = {
    get() {
      accessed = true
      return ids[0]
    }
  }
  const malformed = [
    null,
    [],
    {},
    "preview:1",
    [ids[0], ids[0]],
    [root],
    [f.file],
    [null],
    [123],
    ["tree:4095"],
    ["file:unknown"],
    ["media:" + root],
    [ids[0], "preview:9999"],
    Array(1),
    Array(1025).fill(ids[0]),
    Object.assign([...ids], { extra: true }),
    Object.defineProperty([], 0, accessor)
  ]
  for (const input of [
    null,
    undefined,
    Object.create(f.input),
    { root: f.root, ids },
    { root: f.folder, ids },
    { ...f.input, path: f.file },
    { ...f.input, [Symbol("extra")]: true },
    Object.defineProperty({ root }, "ids", accessor),
    ...malformed.map((value) => ({ root, ids: value }))
  ])
    assert.equal(await verifiedFiles(f.context, input), undefined)
  assert.equal(accessed, false)
  assert.deepEqual(f.reads, [])
})

test("the request and prior listing cannot be retargeted during the navigation read", async (t) => {
  const f = fixture(t)
  const pending = verifiedFiles(f.context, f.input)
  f.input.ids[0] = f.folder
  f.input.root = f.folder
  f.listing.entries.length = 0
  assert.deepEqual(await pending, [f.file])
})

test("unlisted links, omitted rows and descendants of a reloaded folder have no authority", async (t) => {
  const f = fixture(t)
  const { inspector, routes } = f.context
  const [link] = inspector.links(routes.get(sessionId), [{ text: "[note](docs/note.md)" }])
  const id = link.tab.id
  assert.equal(await f.resolve(id), undefined)
  const listing = f.list(f.folder, f.docs)
  assert.equal(rowId(listing, "note.md"), id)
  assert.deepEqual(await f.resolve(id), [f.note])
  f.list()
  assert.equal(await f.resolve(id), undefined)
  const empty = f.list(f.folder, f.docs, [])
  empty.entries.push(...listing.entries)
  assert.equal(await f.resolve(id), undefined)
})

test("the selected root cannot borrow rows from a second workspace on the same checkout", async (t) => {
  const f = fixture(t, (nav) => {
    const workspaceId = "peer"
    const id = "peer-chat"
    nav.workspaces.push({ ...nav.workspaces[0], id: workspaceId, mainSessionId: id })
    nav.sessions.push({ ...nav.sessions[0], id, workspaceId })
    nav.panes.push({ ...nav.panes[0], id: "peer-pane", resourceId: id, workspaceId })
  })
  const peer = f.workspaces.find((row) => row.id === "peer").home.folder
  const id = rowId(f.list(peer), "example.txt")
  assert.deepEqual(await verifiedFiles(f.context, { root: peer, ids: [id] }), [f.file])
  assert.equal(await f.resolve(id), undefined)
  assert.equal(await f.resolve(f.folder, id), undefined)
})

test("a tree file tab must keep its unique registration through listing and verification", async (t) => {
  const f = fixture(t, (nav, { file }) => nav.panes.push(filePane(nav, "editor", file)))
  const { ids } = f.input
  assert.deepEqual(ids, ["file:editor"])
  assert.deepEqual(await f.resolve(...ids), [f.file])
  f.latest.panes.push(filePane(f.latest, "alias", f.file))
  assert.equal(await f.resolve(...ids), undefined)
  f.latest.panes.pop()
  f.latest.panes[1].createdAt = later
  f.context.routes.get(ids[0]).createdAt = later
  assert.equal(await f.resolve(...ids), undefined)
})

test("a preview cannot stand in for a newly registered file or a duplicate pane", async (t) => {
  const f = fixture(t)
  const [preview] = f.input.ids
  f.latest.panes.push(filePane(f.latest, "editor", f.file))
  assert.equal(await f.resolve(preview), undefined)

  const { inspector, info, routes } = f.context
  const fresh = projectNavigation(info, f.latest)
  routes.set("file:editor", fresh.routes.get("file:editor"))
  inspector.register(fresh.workspaces, routes)
  assert.equal(await f.resolve(preview), undefined)
  assert.equal(await f.resolve("file:editor"), undefined)
  const id = rowId(f.list(), "example.txt")
  assert.deepEqual(await f.resolve(id), [f.file])
  f.context.routes.delete(id)
  assert.equal(await f.resolve(id), undefined)
})

test("a file-backed root retains its own source pane when its child is a preview", async (t) => {
  const f = fixture(t, (nav, { note }) => {
    nav.panes = [filePane(nav, "editor", note)]
  })
  assert.deepEqual(await f.resolve(...f.input.ids), [f.file])
  f.latest.panes[0].resourceId = join(f.root, "other.md")
  assert.equal(await f.resolve(...f.input.ids), undefined)
})

test("replacing or editing one file drops the entire selection while ownership is checked", async (t) => {
  for (const change of [
    (f) => {
      renameSync(f.file, join(f.base, "old"))
      writeFileSync(f.file, "file")
    },
    (f) => {
      writeFileSync(f.file, "text")
      utimesSync(f.file, 0, 0)
    },
    (f) => linkSync(f.file, join(f.base, "alias")),
    (f) => {
      renameSync(f.docs, join(f.base, "other"))
      mkdirSync(f.docs)
    }
  ]) {
    const f = fixture(t)
    const pending = f.resolve(f.folder, ...f.input.ids)
    change(f)
    assert.equal(await pending, undefined)
    assert.deepEqual(f.reads, ["navigation"])
  }
})

test(
  "a new symlink cannot stand in for a listed file or directory",
  { skip: process.platform === "win32" },
  async (t) => {
    for (const folder of [true, false]) {
      const f = fixture(t)
      const path = folder ? f.docs : f.file
      const old = join(f.base, "old")
      renameSync(path, old)
      symlinkSync(old, path, folder ? "dir" : "file")
      assert.equal(await f.resolve(f.folder, ...f.input.ids), undefined)
      assert.deepEqual(f.reads, [])
    }
  }
)

test("an in-flight listing refresh invalidates the copied names, including an identical replacement", async (t) => {
  const f = fixture(t)
  const pending = f.resolve(...f.input.ids)
  f.list()
  assert.equal(await pending, undefined)
  assert.deepEqual(await f.resolve(...f.input.ids), [f.file])
  f.context.inspector.request(f.tree, f.context.routes)
  assert.equal(await f.resolve(...f.input.ids), undefined)
})

test("clipboard verification rejects drift in the machine, owner, and latest navigation cursor", async (t) => {
  for (const mutate of [
    (f) => {
      f.latest.machineId = "other"
    },
    (f) => {
      f.latest.serverId = "other"
    },
    (f) => {
      f.latest.eventCursor = -1
    },
    (f) => {
      f.latest.hasNewer = true
    },
    (f) => {
      f.latest.projects[0].locations[0].createdAt = later
    },
    (f) => {
      f.latest.sessions[0].createdAt = later
    },
    (f) => {
      f.latest.workspaces[0].isArchived = true
    },
    (f) => {
      f.latest.panes[0].isHidden = true
    },
    (f) => {
      f.latest.checkouts[0].path = f.docs
    },
    (f) => {
      f.latest.checkouts.push({ ...f.latest.checkouts[0], id: "nested", path: f.docs })
    },
    (f) => {
      f.context.info.kind = "remote"
    },
    (f) => {
      f.context.get = async () => {
        throw new Error("unavailable")
      }
    }
  ]) {
    const f = fixture(t)
    mutate(f)
    assert.equal(await f.resolve(...f.input.ids, f.folder), undefined, String(mutate))
  }
})
