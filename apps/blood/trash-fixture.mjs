import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

import { createEntries } from "./create-entry.mjs"
import { chat } from "./delivery-fixture.mjs"
import { Inspector } from "./inspector.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

export function fixture(t, options = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-trash-")))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, "checkout")
  const docs = join(root, "docs")
  const bin = join(base, "fake-trash")
  mkdirSync(bin)
  mkdirSync(docs, { recursive: true })
  const draft = join(root, "draft.txt")
  const note = join(docs, "note.md")
  writeFileSync(draft, "draft")
  writeFileSync(note, "note")

  const info = { kind: "local", id: "local" }
  const { navigation } = chat(root)
  for (const [id, name] of Object.entries(options.panes ?? {})) {
    navigation.panes.push({
      ...navigation.panes[0],
      id,
      paneType: "file",
      resourceKind: "file",
      resourceId: join(root, name)
    })
  }
  const { routes, workspaces } = projectNavigation(info, navigation)
  const inspector = new Inspector(workspaces, routes)
  const tree = workspaces[0].home.folder
  const reads = []
  const calls = []

  function get(path) {
    reads.push(path)
    options.read?.(navigation, reads.length)
    return navigation
  }

  function move(items) {
    for (const { path } of items) {
      assert.ok(path.startsWith(root + sep))
      assert.equal(realpathSync.native(path), path)
      renameSync(path, join(bin, String(readdirSync(bin).length)))
    }
    return true
  }

  async function recycle(items) {
    calls.push(items)
    if (options.recycle) return options.recycle(items, move)
    return move(items)
  }

  const context = { inspector, info, routes, get, verifyTab }
  const edits = createEntries({ ...context, recycle })

  function list(id = tree, path = root, rows = entries(path)) {
    inspector.request(id, routes)
    const reply = inspector.reply(id, { path, entries: rows })
    edits.offer(id, reply)
    assert.ok(reply.create_key)
    return reply
  }

  const listing = list()
  const file = target(listing, "draft.txt")
  const folder = target(listing, "docs")
  const input = { ticket: 1, root: tree, targets: [file] }
  return {
    ...context,
    ...edits,
    recycle,
    base,
    root,
    docs,
    bin,
    draft,
    note,
    tree,
    reads,
    calls,
    navigation,
    list,
    listing,
    file,
    folder,
    input
  }
}

export function entries(path) {
  return readdirSync(path, { withFileTypes: true }).map((row) => ({
    name: row.name,
    path: join(path, row.name),
    isDirectory: row.isDirectory(),
    isSymbolicLink: row.isSymbolicLink()
  }))
}

export function target(reply, title) {
  const { id } = reply.entries.find((row) => row.title === title)
  return { parent: reply.route, key: reply.create_key, id }
}
